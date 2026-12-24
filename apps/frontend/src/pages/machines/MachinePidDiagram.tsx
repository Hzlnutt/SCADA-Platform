import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useOutletContext, Navigate } from "react-router-dom";
import { usePageActive } from "../../hooks/usePageActive";
import { getUnitById } from "../../data/machines";
import type { MachineOutletContext } from "./MachineLayout";
import PidPageTemplate from "./PidPageTemplate";
import type { Task, Alarm } from "./PidPageTemplate";
import type { ApiSourceRow } from "./MachineConfig";
import { useTelemetryStore } from "../../store/telemetry.store";
import { getJson, postJson } from "../../services/api.client";
import { getSocket } from "../../services/socket.service";
import { telemetryTagIds } from "../../data/industrial-tags";
import { getDefaultSensorConfigs } from "../../data/equipment";
import CoolingWF1U3Pid from "./diagrams/CoolingWF1U3Pid";
import MachineAHU01Pid from "./diagrams/MachineAHU01Pid";
import MachineAHU02Pid from "./diagrams/MachineAHU02Pid";
import MachineAHU03Pid from "./diagrams/MachineAHU03Pid";
import MachineUtilityPid from "./diagrams/MachineUtilityPid";
import {
  St3DurationModal,
  formatDurationHms,
  type St3ActiveProcess,
  type St3BatchDurationRow,
  type St3DurationRecord,
} from "../../components/pid/St3DurationModal";

const TAG_KEY_TO_API_JSON_KEY: Record<string, string> = {
  "cooling-water/supply_temp": "Scaled_Temp_Tank_Colling3_Supp",
  "cooling-water/return_temp": "Scaled_Temp_Tank_Colling3_Return",
  "cooling-water/st3_return_temp": "Scaled_Temp_ST3_Return",
  "cooling-water/eq_temp_st03_supply": "Scaled_Temp_ST3_Supply",
  "cooling-water/eq_press_du03": "Scaled_Press_DUU3",
  "cooling-water/eq_press_bp03": "Scaled_Press_BP",
  "cooling-water/eq_press_prep03": "Scaled_Press_PrepU3",
  "cooling-water/eq_press_st03": "Scaled_Press_ST3",
  "cooling-water/eq_press_washing": "Scaled_Press_Washing",
  "cooling-water/eq_temp_du03": "Scaled_Temp_DU",
  "cooling-water/eq_temp_prep03": "Scaled_Tempt_Prep3_Return",
  "cooling-water/eq_temp_washing": "Scaled_Temp_Washing",
  "cooling-water/basin_lvl": "Scaled_Level_tank_cooling3",
  "cooling-water/fan_status_1": "Status_Fan_CT1",
  "cooling-water/fan_status_2": "Status_Fan_CT2",
  "cooling-water/fan_status_3": "Status_Fan_CT3",
  "cooling-water/motor_status_1": "Status_MTR_CT_P1",
  "cooling-water/motor_status_2": "Status_MTR_CT_P2",
  "cooling-water/motor_status_3": "Status_MTR_CT_P11",
  "cooling-water/eq_status_du03": "Status_MTR_DU45",
  "cooling-water/eq_status_bp03": "Status_MTR_BP",
  "cooling-water/eq_status_prep03": "Status_MTR_Prep3",
  "cooling-water/eq_status_st03": "Status_MTR_ST3_P3",
  "cooling-water/eq_status_washing": "Status_MTR_Washing",
  "cooling-water/st3_heating": "Status_Machine__Heating_ST3",
  "cooling-water/st3_cooling": "Status_Machine__Cooling_ST3",
  "cooling-water/st3_steril": "Status_Machine__Steril_ST3",
  "cooling-water/jumo_pieces": "Jumo_Pieces",
  "cooling-water/pressure_1": "Scaled_Press_CT_P1",
  "cooling-water/pressure_2": "Scaled_Press_CT_P2",
  "cooling-water/pressure_3": "Scaled_Press_CT3_P11",
  "cooling-water/ambient_temp": "7_Ambi_Temp0",
  "cooling-water/ambient_humidity": "7_Ambi_Humy0",
  "cooling-water/ambient_illuminance": "7_Ambi_Iluminance0",
  "cooling-water/ct3_vibra_motor": "1_P11_X_Speed0_Scale",
  "cooling-water/p11_vib_x_speed": "1_P11_X_Speed0_Scale",
  "cooling-water/p11_vib_y_speed": "1_P11_Y_Speed0_Scale",
  "cooling-water/p11_vib_z_speed": "1_P11_Z_Speed0_Scale",
  "cooling-water/p11_temp": "1_P11_Temperature0_Scale",
  "cooling-water/eq_vib_st03": "1_P3_X_Speed0_Scale",
  "cooling-water/p3_vib_x_speed": "1_P3_X_Speed0_Scale",
  "cooling-water/p3_vib_y_speed": "1_P3_Y_Speed0_Scale",
  "cooling-water/p3_vib_z_speed": "1_P3_Z_Speed0_Scale",
  "cooling-water/p3_temp": "1_P3_Temperature0_Scale",
  "cooling-water/cooling_tank_tds": "Scaled_TDS_Tank_Cooling",
  "cooling-water/cooling_tank_ph": "Scaled_PH_Tank_Cooling",
  "cooling-water/makeup_wtr_tds": "Scaled_TDS_Makeup",
  "cooling-water/makeup_wtr_ph": "Scaled_PH_Makeup",
  "cooling-water/makeup_wtr_vol": "Scaled_Vol_Makeup",
  "cooling-water/blowdown_vol": "Scaled_Vol_Blowdown",
};

// ═══════════════════════════════════════════════
// DATA TASK & ALARM PER MESIN (dummy, nanti dari API)
// ═══════════════════════════════════════════════
const machineDataMap: Record<
  string,
  { tasks: Task[]; alarms: Alarm[] }
> = {
  // Contoh untuk Cooling Water System WF1U3
  "cooling-water-1": {
    tasks: [],
    alarms: [],
  },
  // Mesin non-HVAC lainnya...
};

const defaultTemplates = [
  {
    itemKey: "FAN",
    specificKeys: ["FAN-1", "FAN-2", "FAN-3"],
    rules: [
      { targetHours: 500, task: "Check V-Belt Tension" },
      { targetHours: 500, task: "Visual Inspection" },
      { targetHours: 1000, task: "Clean Fan Blades" }
    ]
  },
  {
    itemKey: "MTR",
    specificKeys: ["MTR-1", "MTR-2", "MTR-3", "MTR-4", "MTR-5", "MTR-6", "MTR-7", "MTR-8", "MTR-9"],
    rules: [
      { targetHours: 500, task: "Strainer Inspection" },
      { targetHours: 500, task: "Pump Bearing Lubrication" },
      { targetHours: 1000, task: "Seal/Bearing Inspection" }
    ]
  },
  {
    itemKey: "Dosing Pump",
    specificKeys: ["Dosing Pump 1", "Dosing Pump 2"],
    rules: [
      { targetHours: 500, task: "Strainer Inspection" }
    ]
  },
  {
    itemKey: "Strainer",
    specificKeys: ["Strainer 1", "Strainer 2", "Strainer 3", "Strainer 4", "Strainer 5", "Strainer 6", "Strainer 7", "Strainer 8", "Strainer 9"],
    rules: [
      { targetHours: 200, task: "Check Cleanliness" },
      { targetHours: 600, task: "Clean Filter Element" }
    ]
  },
  {
    itemKey: "Cooling Tower",
    specificKeys: ["CT 1", "CT 2", "CT 3"],
    rules: [
      { targetHours: 600, task: "Basin Debris Clean" },
      { targetHours: 600, task: "Float Valve Inspection" }
    ]
  },
  {
    itemKey: "Cooling Tank",
    specificKeys: ["Cooling Tank"],
    rules: [
      { targetHours: 1000, task: "Basin Sediment Cleaning" },
      { targetHours: 1000, task: "Flushing & Corrosion Inspect" }
    ]
  },
  {
    itemKey: "Panel",
    specificKeys: ["Panel"],
    rules: [
      { targetHours: 1000, task: "Inverter Cleaning" },
      { targetHours: 1000, task: "Wiring Inspection" }
    ]
  }
];

const DEFAULT_TASK_RULES: { id: string; motorKey: string; targetHours: number; taskName: string }[] = [];
let ruleCounter = 1;
defaultTemplates.forEach((tpl) => {
  tpl.specificKeys.forEach((specKey) => {
    tpl.rules.forEach((rule) => {
      DEFAULT_TASK_RULES.push({
        id: String(ruleCounter++),
        motorKey: specKey,
        targetHours: rule.targetHours,
        taskName: `${specKey} - ${rule.task}`
      });
    });
  });
});

const MOTOR_KEY_TO_TAG_ID: Record<string, string> = {
  "FAN-1": "cooling-water/fan_status_1",
  "FAN-2": "cooling-water/fan_status_2",
  "FAN-3": "cooling-water/fan_status_3",
  "MTR-1": "cooling-water/motor_status_1",
  "MTR-2": "cooling-water/motor_status_2",
  "MTR-3": "cooling-water/motor_status_3",
  "MTR-4": "cooling-water/eq_status_du03",
  "MTR-5": "cooling-water/eq_status_bp03",
  "MTR-6": "cooling-water/eq_status_prep03",
  "MTR-7": "cooling-water/eq_status_st03",
  "MTR-8": "cooling-water/eq_status_washing",
  "MTR-9": "cooling-water/eq_status_minilab",
  "Dosing Pump 1": "cooling-water/dosing_pump_1",
  "Dosing Pump 2": "cooling-water/dosing_pump_2",
  "Strainer 1": "cooling-water/strainer_1",
  "Strainer 2": "cooling-water/strainer_2",
  "Strainer 3": "cooling-water/strainer_3",
  "Strainer 4": "cooling-water/strainer_4",
  "Strainer 5": "cooling-water/strainer_5",
  "Strainer 6": "cooling-water/strainer_6",
  "Strainer 7": "cooling-water/strainer_7",
  "Strainer 8": "cooling-water/strainer_8",
  "Strainer 9": "cooling-water/strainer_9",
  "CT 1": "cooling-water/ct_1",
  "CT 2": "cooling-water/ct_2",
  "CT 3": "cooling-water/ct_3",
  "Cooling Tank": "cooling-water/cooling_tank",
  "Panel": "cooling-water/panel"
};

// ── Data default jika unitId tidak ditemukan ────────────
const defaultData: { tasks: Task[]; alarms: Alarm[] } = {
  tasks: [],
  alarms: [],
};

// ── Mapping diagram ──────────────────────────────────────
const diagramMap: Record<string, React.ComponentType<any>> = {
  "cooling-water-1": CoolingWF1U3Pid,
  "ahu-01": MachineAHU01Pid,
  "ahu-02": MachineAHU02Pid,
  "ahu-03": MachineAHU03Pid,
  "utility": MachineUtilityPid,
};

function selectPidDiagram(unitId: string) {
  if (diagramMap[unitId]) return diagramMap[unitId];
  const matchedKey = Object.keys(diagramMap).find((key) =>
    unitId.startsWith(key)
  );
  if (matchedKey) return diagramMap[matchedKey];
  return null;
}

// ═══════════════════════════════════════════════
// HELPER: Cek Apakah Mesin HVAC Target
// ═══════════════════════════════════════════════
const isHvacTarget = (unitId: string) => {
  return unitId === "hvac-qc-retained-sample" || unitId === "hvac-wh-3"; // Tambahkan unit HVAC lain di sini
};

// ═══════════════════════════════════════════════
// KOMPONEN UTAMA
// ═══════════════════════════════════════════════
export default function MachinePidDiagram() {
  const { unitId } = useOutletContext<MachineOutletContext>();
  const machine = getUnitById(unitId);

  const [apiSourceUrls, setApiSourceUrls] = useState<Record<string, string>>({});
  const [jsonKeyMap, setJsonKeyMap] = useState<Record<string, string>>({});

  // Reset and sync API sources from LocalStorage/Postgres when unitId changes
  useEffect(() => {
    const defaultMap: Record<string, string> = {};
    if (unitId.startsWith("cooling-water")) {
      const defaultUrl = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/cooling3";
      const sensorList = getDefaultSensorConfigs(unitId);
      sensorList.forEach((s) => {
        defaultMap[s.tagKey] = defaultUrl;
      });
    }

    // Load URLs
    const savedUrls = localStorage.getItem(`scada.config.api_sources.${unitId}`);
    if (savedUrls) {
      try {
        const parsed = JSON.parse(savedUrls);
        const healed: Record<string, string> = {};
        Object.entries(parsed).forEach(([key, val]) => {
          if (typeof val === "string") {
            healed[key] = val;
          }
        });
        setApiSourceUrls({ ...defaultMap, ...healed });
      } catch (e) {
        setApiSourceUrls(defaultMap);
      }
    } else {
      setApiSourceUrls(defaultMap);
    }

    // Load JSON Key map
    const savedList = localStorage.getItem(`scada.config.api_sources_list.${unitId}`);
    if (savedList) {
      try {
        const parsed = JSON.parse(savedList);
        const map: Record<string, string> = {};
        if (Array.isArray(parsed)) {
          parsed.forEach((row: any) => {
            if (row.tagKey && row.jsonKey) {
              map[row.tagKey] = row.jsonKey;
            }
          });
        }
        setJsonKeyMap(map);
      } catch (e) {
        setJsonKeyMap({});
      }
    } else {
      setJsonKeyMap({});
    }

    // Fetch fresh map from DB
    getJson<{ success: boolean; sources: Record<string, string> | null; rows?: ApiSourceRow[] | null }>(
      `/config/api-sources-map?unitId=${unitId}`
    )
      .then((res) => {
        if (res && res.success) {
          if (res.sources) {
            setApiSourceUrls((prev) => ({ ...prev, ...res.sources }));
            localStorage.setItem(`scada.config.api_sources.${unitId}`, JSON.stringify(res.sources));
          }
          if (res.rows) {
            localStorage.setItem(`scada.config.api_sources_list.${unitId}`, JSON.stringify(res.rows));
            const map: Record<string, string> = {};
            res.rows.forEach((row) => {
              if (row.tagKey && row.jsonKey) {
                map[row.tagKey] = row.jsonKey;
              }
            });
            setJsonKeyMap(map);
          }
        }
      })
      .catch((err) => console.error("Failed to load API sources map from DB:", err));
  }, [unitId]);

  const [apiLiveData, setApiLiveData] = useState<Record<string, any>>({});

  const isPageActive = usePageActive();

  useEffect(() => {
    let isMounted = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fetchActiveApiData = async () => {
      if (!isPageActive) {
        if (isMounted) timer = setTimeout(fetchActiveApiData, 1000);
        return;
      }
      if (inFlight) return;
      const uniqueUrls = Array.from(new Set(Object.values(apiSourceUrls).filter((u) => u.trim())));
      if (uniqueUrls.length === 0) {
        if (isMounted) setApiLiveData({});
        return;
      }

      inFlight = true;
      try {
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
              } else {
                aggregatedData[url] = null;
              }
            } catch (err) {
              console.error(`Live API poll error on P&ID diagram for URL ${url}:`, err);
              aggregatedData[url] = null;
            }
          })
        );

        if (isMounted) {
          setApiLiveData((prev) => {
            try {
              if (JSON.stringify(prev) === JSON.stringify(aggregatedData)) return prev;
            } catch {
              // fall through
            }
            return aggregatedData;
          });
        }
      } finally {
        inFlight = false;
        if (isMounted) timer = setTimeout(fetchActiveApiData, 1000);
      }
    };

    fetchActiveApiData();
    return () => {
      isMounted = false;
      if (timer) clearTimeout(timer);
    };
  }, [apiSourceUrls, isPageActive]);

  const latest = useTelemetryStore((state) => state.latest);

  const mergedLatest = useMemo(() => {
    const merged = { ...latest };
    if (unitId.startsWith("cooling-water")) {
      Object.entries(apiSourceUrls).forEach(([tagKey, url]) => {
        if (tagKey === "cooling-water/delta_temp") {
          const retKey = jsonKeyMap["cooling-water/return_temp"] || TAG_KEY_TO_API_JSON_KEY["cooling-water/return_temp"];
          const suppKey = jsonKeyMap["cooling-water/supply_temp"] || TAG_KEY_TO_API_JSON_KEY["cooling-water/supply_temp"];
          const retUrl = apiSourceUrls["cooling-water/return_temp"] || "";
          const suppUrl = apiSourceUrls["cooling-water/supply_temp"] || "";
          const retVal = retKey && retUrl ? (apiLiveData[retUrl]?.[retKey] ?? apiLiveData[retUrl]?.[retKey === "Scaled_Temp_Tank_Cooling3_Return" ? "Scaled_Temp_Tank_Colling3_Return" : retKey]) : undefined;
          const suppVal = suppKey && suppUrl ? (apiLiveData[suppUrl]?.[suppKey] ?? apiLiveData[suppUrl]?.[suppKey === "Scaled_Temp_Tank_Cooling3_Supp" ? "Scaled_Temp_Tank_Colling3_Supp" : suppKey]) : undefined;

          if (typeof retVal === "number" && typeof suppVal === "number") {
            merged[tagKey] = {
              ts: new Date().toISOString(),
              value: Number((retVal - suppVal).toFixed(2)),
              quality: "good",
              meta: { tagId: tagKey }
            };
          } else if ((retUrl && apiLiveData[retUrl] === null) || (suppUrl && apiLiveData[suppUrl] === null)) {
            merged[tagKey] = {
              ts: new Date().toISOString(),
              value: "Gagal Polling API",
              quality: "bad",
              meta: { tagId: tagKey }
            };
          } else {
            merged[tagKey] = {
              ts: new Date().toISOString(),
              value: "xx",
              quality: "bad",
              meta: { tagId: tagKey }
            };
          }
          return;
        }

        if (!url.trim()) {
          // Keep live Socket.IO value if available (e.g. newly wired ambient/vibration tags before DB config refresh)
          if (latest[tagKey] && latest[tagKey].quality === "good" && latest[tagKey].value !== null && latest[tagKey].value !== undefined) {
            merged[tagKey] = latest[tagKey];
            return;
          }
          merged[tagKey] = {
            ts: new Date().toISOString(),
            value: "xx",
            quality: "bad",
            meta: { tagId: tagKey }
          };
          return;
        }

        let jsonKey = jsonKeyMap[tagKey] || TAG_KEY_TO_API_JSON_KEY[tagKey] || tagKey.split("/")[1];
        if (!jsonKey) {
          merged[tagKey] = {
            ts: new Date().toISOString(),
            value: "xx",
            quality: "bad",
            meta: { tagId: tagKey }
          };
          return;
        }

        let val = apiLiveData[url]?.[jsonKey];
        if (val === undefined && jsonKey && apiLiveData[url]) {
          if (jsonKey === "Scaled_Temp_Tank_Cooling3_Supp") val = apiLiveData[url]?.["Scaled_Temp_Tank_Colling3_Supp"];
          else if (jsonKey === "Scaled_Temp_Tank_Colling3_Supp") val = apiLiveData[url]?.["Scaled_Temp_Tank_Cooling3_Supp"];
          else if (jsonKey === "Scaled_Temp_Tank_Cooling3_Return") val = apiLiveData[url]?.["Scaled_Temp_Tank_Colling3_Return"];
          else if (jsonKey === "Scaled_Temp_Tank_Colling3_Return") val = apiLiveData[url]?.["Scaled_Temp_Tank_Cooling3_Return"];
          else if (jsonKey === "Scaled_Press_DUU3") val = apiLiveData[url]?.["Scaled_Press_DU3"];
          else if (jsonKey === "Scaled_Press_PrepU3") val = apiLiveData[url]?.["Scaled_Press_Prep3"];
          else if (jsonKey === "Status_Fan_C11") val = apiLiveData[url]?.["Status_Fan_CT1"];
        }

        if (val !== undefined && val !== null) {
          merged[tagKey] = {
            ts: new Date().toISOString(),
            value: val,
            quality: "good",
            meta: { tagId: tagKey }
          };
        } else if (latest[tagKey] && latest[tagKey].quality === "good" && latest[tagKey].value !== null && latest[tagKey].value !== undefined) {
          merged[tagKey] = latest[tagKey];
        } else if (apiLiveData[url] === null) {
          merged[tagKey] = {
            ts: new Date().toISOString(),
            value: "Gagal Polling API",
            quality: "bad",
            meta: { tagId: tagKey }
          };
        } else {
          merged[tagKey] = {
            ts: new Date().toISOString(),
            value: "xx",
            quality: "bad",
            meta: { tagId: tagKey }
          };
        }
      });

      const finalRet = merged["cooling-water/return_temp"]?.value;
      const finalSupp = merged["cooling-water/supply_temp"]?.value;
      const finalRetNum = typeof finalRet === "number" ? finalRet : parseFloat(String(finalRet));
      const finalSuppNum = typeof finalSupp === "number" ? finalSupp : parseFloat(String(finalSupp));
      if (!isNaN(finalRetNum) && !isNaN(finalSuppNum)) {
        merged["cooling-water/delta_temp"] = {
          ts: new Date().toISOString(),
          value: Number((finalRetNum - finalSuppNum).toFixed(2)),
          quality: "good",
          meta: { tagId: "cooling-water/delta_temp" }
        };
      }
    }
    return merged;
  }, [latest, apiSourceUrls, apiLiveData, unitId, jsonKeyMap]);

  // Load sensor configurations from Configuration page (local storage or default)
  const sensorConfigs = useMemo(() => {
    let configs = getDefaultSensorConfigs(unitId);
    const savedSensor = localStorage.getItem(`scada.config.sensor.${unitId}`);
    if (savedSensor) {
      try {
        configs = JSON.parse(savedSensor);
      } catch (e) {}
    }
    return configs;
  }, [unitId]);

  const [selectedTaskFilter, setSelectedTaskFilter] = useState<
    "all" | "overdue" | "open" | "close"
  >("all");

  // ── 24/7 Server-Persisted ST-3 Process Duration (PostgreSQL + Live Socket.IO Sync) ──
  const [durationModalOpen, setDurationModalOpen] = useState(false);
  const [activeSt3Session, setActiveSt3Session] = useState<St3DurationRecord | null>(null);
  const [st3Batches, setSt3Batches] = useState<St3BatchDurationRow[]>([]);
  const [st3Sessions, setSt3Sessions] = useState<St3DurationRecord[]>([]);
  const [st3JumoBatchNumber, setSt3JumoBatchNumber] = useState<string | null>(null);
  const [st3JumoPiecesFromDb, setSt3JumoPiecesFromDb] = useState<string | null>(null);
  const [st3DurationLoading, setSt3DurationLoading] = useState(false);
  const [liveSt3DurationSeconds, setLiveSt3DurationSeconds] = useState<number>(0);
  const liveAnchorRef = useRef<{ baseSeconds: number; syncedAtMs: number }>({
    baseSeconds: 0,
    syncedAtMs: Date.now(),
  });

  const currentSt3Process = useMemo<St3ActiveProcess | "STANDBY" | "xx">(() => {
    const heatVal = mergedLatest["cooling-water/st3_heating"]?.value;
    const coolVal = mergedLatest["cooling-water/st3_cooling"]?.value;
    const sterilVal = mergedLatest["cooling-water/st3_steril"]?.value;

    const isHeating = heatVal === 1 || heatVal === true || heatVal === "ON";
    const isCooling = coolVal === 1 || coolVal === true || coolVal === "ON";
    const isSteril = sterilVal === 1 || sterilVal === true || sterilVal === "ON";

    const hasHeating = heatVal !== undefined && heatVal !== "XX" && heatVal !== "xx" && heatVal !== "Belum Ada API";
    const hasCooling = coolVal !== undefined && coolVal !== "XX" && coolVal !== "xx" && coolVal !== "Belum Ada API";
    const hasSteril = sterilVal !== undefined && sterilVal !== "XX" && sterilVal !== "xx" && sterilVal !== "Belum Ada API";

    if (!hasHeating && !hasCooling && !hasSteril) return "xx";
    if (heatVal === "Belum Ada API" || coolVal === "Belum Ada API" || sterilVal === "Belum Ada API") return "xx";
    if (heatVal === "xx" || coolVal === "xx" || sterilVal === "xx") return "xx";

    if (isHeating) return "HEATING";
    if (isCooling) return "COOLING";
    if (isSteril) return "STERIL";
    return "STANDBY";
  }, [mergedLatest]);

  const currentSt3JumoPieces = useMemo<string | null>(() => {
    const val = mergedLatest["cooling-water/jumo_pieces"]?.value;
    if (val === undefined || val === null || val === "XX" || val === "xx" || val === "Belum Ada API") {
      return st3JumoPiecesFromDb;
    }
    const str = String(val).trim();
    return str || st3JumoPiecesFromDb;
  }, [mergedLatest, st3JumoPiecesFromDb]);

  const currentSt3Lot = useMemo<string>(() => {
    const str = currentSt3JumoPieces;
    if (!str) return "—";
    if (str.includes("/")) {
      const part = str.split("/")[1]?.trim();
      return part || str;
    }
    return str;
  }, [currentSt3JumoPieces]);

  const fetchSt3Durations = useCallback(async () => {
    if (!unitId.startsWith("cooling-water")) return;
    setSt3DurationLoading(true);
    try {
      const res = await getJson<{
        success?: boolean;
        data?: {
          current?: {
            phase?: string;
            jumoBatchNumber?: string | null;
            jumoPieces?: string | null;
            activeSession?: St3DurationRecord | null;
          };
          batches?: St3BatchDurationRow[];
          sessions?: St3DurationRecord[];
        };
      }>(`/analytics/process-durations?unitId=${encodeURIComponent(unitId)}&machineCode=ST-3&limit=300`);
      const payload = res?.data;
      if (!payload) return;

      const nextActive = payload.current?.activeSession ?? null;
      setActiveSt3Session(nextActive);
      setSt3Batches(Array.isArray(payload.batches) ? payload.batches : []);
      setSt3Sessions(Array.isArray(payload.sessions) ? payload.sessions : []);
      setSt3JumoBatchNumber(payload.current?.jumoBatchNumber ?? null);
      if (payload.current?.jumoPieces) {
        setSt3JumoPiecesFromDb(payload.current.jumoPieces);
      }

      const baseSec = nextActive ? Math.max(0, Number(nextActive.durationSeconds) || 0) : 0;
      liveAnchorRef.current = { baseSeconds: baseSec, syncedAtMs: Date.now() };
      setLiveSt3DurationSeconds(baseSec);
    } catch (err) {
      console.warn("Failed to load ST-3 process durations from DB:", err);
    } finally {
      setSt3DurationLoading(false);
    }
  }, [unitId]);

  // Clear obsolete browser-local timer key + hydrate from PostgreSQL + subscribe to Socket.IO updates
  useEffect(() => {
    if (!unitId.startsWith("cooling-water")) return;
    try {
      localStorage.removeItem(`scada.cooling.st3_duration_state.${unitId}`);
    } catch {
      // ignore
    }

    void fetchSt3Durations();

    const socket = getSocket();
    const handleProcessDurationUpdate = (payload: any) => {
      if (!payload || payload.unitId !== unitId || String(payload.machineCode || "").toUpperCase() !== "ST-3") {
        return;
      }
      const nextActive: St3DurationRecord | null = payload.activeSession ?? null;
      setActiveSt3Session(nextActive);
      if (payload.jumoBatchNumber !== undefined) {
        setSt3JumoBatchNumber(payload.jumoBatchNumber ?? null);
      }
      if (payload.jumoPieces) {
        setSt3JumoPiecesFromDb(payload.jumoPieces);
      }
      const baseSec = nextActive ? Math.max(0, Number(nextActive.durationSeconds) || 0) : 0;
      liveAnchorRef.current = { baseSeconds: baseSec, syncedAtMs: Date.now() };
      setLiveSt3DurationSeconds(baseSec);
      // Re-fetch authoritative aggregated batches & sessions from PostgreSQL on phase transitions
      void fetchSt3Durations();
    };

    const handleReconnect = () => {
      void fetchSt3Durations();
    };

    socket.on("process_duration:update", handleProcessDurationUpdate);
    socket.on("connect", handleReconnect);

    const syncInterval = window.setInterval(() => {
      if (isPageActive) {
        void fetchSt3Durations();
      }
    }, 30_000);

    return () => {
      socket.off("process_duration:update", handleProcessDurationUpdate);
      socket.off("connect", handleReconnect);
      window.clearInterval(syncInterval);
    };
  }, [unitId, isPageActive, fetchSt3Durations]);

  // Strictly guarantee timer is NEVER active when PROSES ST is STANDBY
  const isPhaseRunningLive =
    currentSt3Process === "HEATING" ||
    currentSt3Process === "STERIL" ||
    currentSt3Process === "COOLING";
  const isSt3TimerRunning = Boolean(activeSt3Session) && (currentSt3Process === "xx" || isPhaseRunningLive);

  // Smooth 1-second display tick anchored to server duration while actively running
  useEffect(() => {
    if (!isSt3TimerRunning) {
      setLiveSt3DurationSeconds(0);
      return;
    }
    const updateTick = () => {
      const { baseSeconds, syncedAtMs } = liveAnchorRef.current;
      const elapsed = Math.max(0, Math.floor((Date.now() - syncedAtMs) / 1000));
      setLiveSt3DurationSeconds(baseSeconds + elapsed);
    };
    updateTick();
    const timer = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(timer);
  }, [isSt3TimerRunning, activeSt3Session?.id]);

  const st3DurationText = isSt3TimerRunning ? formatDurationHms(liveSt3DurationSeconds) : "00:00:00";
  const st3DurationCount = st3Batches.length;

  if (!machine) return null;

  // ── Ambil task & alarm khusus untuk mesin ini ──────────
  const data = machineDataMap[unitId] ?? defaultData;
  const [dbAlarms, setDbAlarms] = useState<Alarm[]>([]);

  const formatAlarmTitle = (code: string, rawMessage: string) => {
    const codeStr = String(code || "").toLowerCase();
    const msgStr = String(rawMessage || "").toLowerCase();

    // Check by tag key or prefix first
    if (codeStr.includes("bp03") || codeStr.includes("bp-3")) {
      if (codeStr.includes("press") || msgStr.includes("tekanan") || msgStr.includes("press")) {
        return "ALARM TEKANAN - MTR-5 (BP-3)";
      }
    }
    if (codeStr.includes("du03") || codeStr.includes("du-3")) {
      if (codeStr.includes("press") || msgStr.includes("tekanan") || msgStr.includes("press")) {
        return "ALARM TEKANAN - MTR-4 (DU-3)";
      }
    }
    if (codeStr.includes("prep03") || codeStr.includes("sp-3") || codeStr.includes("sp3")) {
      if (codeStr.includes("press") || msgStr.includes("tekanan") || msgStr.includes("press")) {
        return "ALARM TEKANAN - MTR-6 (SP-3)";
      }
    }
    if (codeStr.includes("st03") || codeStr.includes("st-3") || codeStr.includes("st3")) {
      if (codeStr.includes("press") || msgStr.includes("tekanan") || msgStr.includes("press")) {
        return "ALARM TEKANAN - MTR-7 (ST-3)";
      }
      if (codeStr.includes("temp") || msgStr.includes("suhu") || msgStr.includes("temp")) {
        return "ALARM SUHU - MTR-7 (ST-3)";
      }
    }

    if (codeStr.includes("supply_temp") || msgStr.includes("supply temp")) return "ALARM SUHU SUPPLY WATER";
    if (codeStr.includes("return_temp") || msgStr.includes("return temp")) return "ALARM SUHU RETURN WATER";
    if (codeStr.includes("cooling_tank_tds") || msgStr.includes("tds")) return "ALARM TDS COOLING TANK";
    if (codeStr.includes("cooling_tank_ph") || msgStr.includes("ph")) return "ALARM PH COOLING TANK";
    if (codeStr.includes("basin_lvl") || msgStr.includes("level") || msgStr.includes("basin")) return "ALARM LEVEL COOLING TANK";
    if (codeStr.includes("chemical_357")) return "ALARM CHEMICAL 357";
    if (codeStr.includes("chemical_327")) return "ALARM CHEMICAL 327/317";
    
    if (codeStr.includes("high_pressure") || msgStr.includes("tekanan tinggi")) return "ALARM TEKANAN TINGGI";
    if (codeStr.includes("high_temp") || msgStr.includes("suhu tinggi")) return "ALARM SUHU TINGGI";

    return String(code || "")
      .replace(/^(pid-threshold:|threshold:)/i, "")
      .replace(/^cooling-water\//i, "")
      .toUpperCase();
  };

  const formatAlarmMessage = (rawMessage: string, tagId: string) => {
    if (!rawMessage) return "Terdeteksi kondisi alarm pada sensor.";

    let msg = rawMessage;
    
    // Resolve live value from tagId or message content
    let liveVal: any = undefined;
    if (tagId && mergedLatest[tagId]?.value !== undefined) {
      liveVal = mergedLatest[tagId].value;
    } else if (tagId && !tagId.startsWith("cooling-water/") && mergedLatest[`cooling-water/${tagId}`]?.value !== undefined) {
      liveVal = mergedLatest[`cooling-water/${tagId}`].value;
    } else if (tagId && tagId.startsWith("cooling-water/") && mergedLatest[tagId.replace("cooling-water/", "")]?.value !== undefined) {
      liveVal = mergedLatest[tagId.replace("cooling-water/", "")].value;
    }

    // If still not resolved, try matching equip name from message against sensorConfigs
    if (liveVal === undefined || liveVal === "xx" || liveVal === "XX") {
      const match = rawMessage.match(/\[(.*?)\]/);
      if (match && match[1]) {
        const equipName = match[1].toLowerCase().trim();
        const foundSensor = sensorConfigs.find(
          (s) =>
            s.tagName.toLowerCase() === equipName ||
            s.tagKey.toLowerCase() === equipName ||
            s.tagKey.replace(/^cooling-water\//i, "").toLowerCase() === equipName ||
            equipName.includes(s.tagName.toLowerCase()) ||
            s.tagName.toLowerCase().includes(equipName)
        );
        if (foundSensor && mergedLatest[foundSensor.tagKey]?.value !== undefined) {
          liveVal = mergedLatest[foundSensor.tagKey].value;
        }
      }
    }

    const hasLive = liveVal !== undefined && liveVal !== null && liveVal !== "xx" && liveVal !== "XX";

    if (msg.includes("Limit of") || msg.includes("limit of")) {
      msg = msg.replace(
        /\[(.*?)\] (exceeds|is below) (Alarm|Warning) Limit of (.*?) \((Current|Nilai saat ini): (.*?)\)/gi,
        (_, equip, direction, type, limit, _currLabel, curr) => {
          let valStr = curr;
          if (hasLive) {
            const unitMatch = limit.trim().match(/[a-zA-Z°%µ/³]+/);
            const unit = unitMatch ? " " + unitMatch[0] : "";
            const numVal = typeof liveVal === "number" ? liveVal.toFixed(1) : String(liveVal);
            valStr = numVal + unit;
          }
          const dirText = direction.toLowerCase() === "exceeds" ? "melebihi" : "di bawah";
          const typeText = type.toLowerCase() === "alarm" ? "batas aman" : "batas warning";
          const labelPrefix =
            equip.toLowerCase().includes("press") || equip.toLowerCase().includes("bar")
              ? "Tekanan pada "
              : equip.toLowerCase().includes("temp") || equip.toLowerCase().includes("suhu")
              ? "Suhu pada "
              : "";
          return `${labelPrefix}${equip} ${dirText} ${typeText} (${limit}). Nilai saat ini: ${valStr}`;
        }
      );
    } else if (msg.includes("Nilai saat ini:") && hasLive) {
      msg = msg.replace(/Nilai saat ini:\s*([^\s.,)]+)(\s*[a-zA-Z°%µ/³]*)/i, () => {
        const numVal = typeof liveVal === "number" ? liveVal.toFixed(1) : String(liveVal);
        return `Nilai saat ini: ${numVal}`;
      });
    }

    return msg;
  };

  const [rawDbAlarms, setRawDbAlarms] = useState<any[]>([]);

  const fetchActiveAlarms = async () => {
    try {
      const res = await getJson<{ data: any[] }>(`/alarms/active?unit=${unitId}&limit=20`);
      if (res && Array.isArray(res.data)) {
        setRawDbAlarms(res.data);
      }
    } catch (err) {
      console.error("Failed to fetch active alarms from DB:", err);
    }
  };

  const dynamicAlarmsList = useMemo<Alarm[]>(() => {
    return rawDbAlarms.map((item: any) => {
      const severity: "critical" | "warning" | "info" =
        item.severity === "critical" || item.severity === "high"
          ? "critical"
          : item.severity === "warning" || item.severity === "medium"
          ? "warning"
          : "info";

      const ts = item.lastTs
        ? new Date(item.lastTs).toLocaleTimeString("en-US", { hour12: false })
        : new Date().toLocaleTimeString("en-US", { hour12: false });

      return {
        id: Number(item.id) || item.id,
        code: formatAlarmTitle(item.alarmKey || item.tagId || "ALM", item.message || ""),
        message: formatAlarmMessage(item.message || "", item.tagId || ""),
        severity,
        timestamp: ts,
        status: item.status || "Active",
        clearedAt: item.clearedAt ? new Date(item.clearedAt).toLocaleTimeString("en-US", { hour12: false }) : "—",
        rtn: item.rtn || "—",
        operatorName: item.operatorName || "—",
        operatorAction: item.operatorAction || "—",
        approverName: item.approverName || "—"
      };
    });
  }, [rawDbAlarms, mergedLatest, sensorConfigs]);

  useEffect(() => {
    fetchActiveAlarms();
    const alarmInterval = setInterval(() => {
      if (isPageActive) fetchActiveAlarms();
    }, 6000);
    return () => clearInterval(alarmInterval);
  }, [unitId, isPageActive]);

  const [runningHours, setRunningHours] = useState<Record<string, number>>({});
  const [pidThresholds, setPidThresholds] = useState<any>(null);
  const [sensorRules, setSensorRules] = useState<any[]>([]);

  useEffect(() => {
    getJson<{ data: any[] }>(`/config/sensor-rules?unitId=${unitId}`)
      .then((res) => {
        if (res && Array.isArray(res.data)) {
          setSensorRules(res.data);
        }
      })
      .catch((err) => console.error("Failed to load sensor rules for P&ID:", err));
  }, [unitId]);

  const sensorRulesMap = useMemo(() => {
    return sensorRules.reduce((acc, rule) => {
      acc[rule.tagKey] = rule;
      return acc;
    }, {} as Record<string, any>);
  }, [sensorRules]);

  const [dbTasks, setDbTasks] = useState<any[]>([]);
  const [dateRange, setDateRange] = useState<{ startDate: string; endDate: string }>(() => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const formatDate = (d: Date) => d.toISOString().split("T")[0];
    return { startDate: formatDate(start), endDate: formatDate(end) };
  });

  const isCooling = unitId === "cooling-water-1" || unitId === "cooling-water-2" || unitId === "cooling-water-3";

  const fetchTasks = async () => {
    if (!isPageActive) return;
    try {
      const query = `unitId=${unitId}&startDate=${dateRange.startDate}&endDate=${dateRange.endDate}`;
      const res = await getJson<{ data: any[] }>(`/config/rh-tasks?${query}`);
      if (res && res.data) {
        setDbTasks(res.data);
      }
    } catch (err) {
      console.error("Failed to fetch running hours tasks:", err);
    }
  };

  const handleToggleCompleteTask = async (taskId: string) => {
    try {
      await postJson(`/config/rh-tasks/${taskId}/complete`, {});
      fetchTasks();
      const rhRes = await getJson<{ data: Record<string, number> }>("/analytics/running-hours");
      if (rhRes && rhRes.data) {
        setRunningHours(rhRes.data);
      }
    } catch (err) {
      console.error("Failed to complete task:", err);
    }
  };

  let allTasks: Task[] = [];
  if (isCooling) {
    allTasks = dbTasks.map((task) => {
      const isClosed = task.status === "close";
      const actualHoursStr = isClosed 
        ? `${parseFloat(task.actual_hours_at_trigger).toFixed(1)}h`
        : `${(runningHours[MOTOR_KEY_TO_TAG_ID[task.motor_key]] || parseFloat(task.actual_hours_at_trigger) || 0.0).toFixed(1)}h`;
      
      const title = `${task.motor_key} (Running: ${actualHoursStr}) - ${task.task_name} (Target: ${task.target_hours}h)`;

      return {
        id: task.id,
        title,
        status: task.status,
        openedMonth: task.status !== "close",
        createdDate: new Date(task.created_at).toLocaleDateString(),
        taskKey: String(task.id),
        completionStatus: task.completion_status
      };
    });
  } else {
    allTasks = data.tasks;
  }

  // 1. Fetch thresholds once on mount
  useEffect(() => {
    getJson<{ data: any }>("/config/pid-thresholds")
      .then((res) => {
        if (res && res.data) {
          setPidThresholds(res.data);
        }
      })
      .catch((err) => console.error("Failed to fetch initial threshold data:", err));
  }, []);

  // 2. Poll running hours every 30 seconds
  useEffect(() => {
    const fetchRH = async () => {
      if (!isPageActive) return;
      try {
        const res = await getJson<{ data: Record<string, number> }>("/analytics/running-hours");
        if (res && res.data) {
          setRunningHours(res.data);
        }
      } catch (err) {
        console.error("Failed to fetch running hours data:", err);
      }
    };
    fetchRH();
    const rhInterval = setInterval(fetchRH, 30000);
    return () => clearInterval(rhInterval);
  }, [isPageActive]);

  // 3. Fallback latest telemetry sync every 10s (Socket.IO already pushes live 1s updates; avoids triple re-renders)
  useEffect(() => {
    const fetchLatestTelemetry = async () => {
      if (!isPageActive) return;
      try {
        const res = await getJson<{ data: any[] }>(`/telemetry/latest?tagIds=${telemetryTagIds.join(",")}`);
        if (res && Array.isArray(res.data)) {
          const points = res.data.map((doc: any) => ({
            ts: doc.ts,
            value: doc.value,
            quality: doc.quality,
            meta: doc.meta
          }));
          useTelemetryStore.getState().addPoints(points);
        }
      } catch (err) {
        console.error("Failed to fetch latest telemetry:", err);
      }
    };
    fetchLatestTelemetry();
    const telInterval = setInterval(fetchLatestTelemetry, 10000);
    return () => clearInterval(telInterval);
  }, [isPageActive]);

  useEffect(() => {
    if (isCooling) {
      fetchTasks();
      const interval = setInterval(fetchTasks, 30000);
      return () => clearInterval(interval);
    }
  }, [unitId, dateRange.startDate, dateRange.endDate, isPageActive]);

  const getStatus = (tagId: string) => {
    const val = mergedLatest[tagId]?.value;
    if (typeof val === "number") return val === 1;
    if (typeof val === "boolean") return val;
    if (typeof val === "string") {
      const upper = val.toUpperCase();
      return upper === "ON" || upper === "RUNNING" || upper === "1" || upper === "TRUE";
    }
    return false;
  };

  const motorStatus = {
    "FAN-1": getStatus("cooling-water/fan_status_1"),
    "FAN-2": getStatus("cooling-water/fan_status_2"),
    "FAN-3": getStatus("cooling-water/fan_status_3"),
    "MTR-1": getStatus("cooling-water/motor_status_1"),
    "MTR-2": getStatus("cooling-water/motor_status_2"),
    "MTR-3": getStatus("cooling-water/motor_status_3"),
    "MTR-4": getStatus("cooling-water/eq_status_du03"),
    "MTR-5": getStatus("cooling-water/eq_status_bp03"),
    "MTR-6": getStatus("cooling-water/eq_status_prep03"),
    "MTR-7": getStatus("cooling-water/eq_status_st03"),
    "MTR-8": getStatus("cooling-water/eq_status_washing"),
    "MTR-9": getStatus("cooling-water/eq_status_minilab"),
  };

  const taskInfo = {
    taskOverdue: allTasks.filter((t) => t.status === "overdue").length,
    taskOpen: allTasks.filter((t) => t.status === "open").length,
    taskClose: allTasks.filter((t) => t.status === "close").length,
  };

  const PidDiagram = selectPidDiagram(unitId);

  // ── KONDISI KHUSUS UNTUK HVAC ──────────────────────────
  if (isHvacTarget(unitId)) {
    return <Navigate to={`/machines/hvac/${unitId}/custom-tab/ahu-01`} replace />;
  }

  // ── LAYOUT STANDAR (NON-HVAC) ──────────────────────────
  return (
    <>
      <PidPageTemplate
        machineName={machine.name}
        allOn={false}
        onToggleAllOn={() => {}}
        tasks={allTasks}
        selectedTaskFilter={selectedTaskFilter}
        onFilterChange={setSelectedTaskFilter}
        taskInfo={taskInfo}
        alarms={dynamicAlarmsList}
        onToggleCompleteTask={handleToggleCompleteTask}
        dateRange={dateRange}
        onChangeDateRange={setDateRange}
      >
        {PidDiagram ? (
          <PidDiagram
            motorStatus={motorStatus}
            runningHours={runningHours}
            pidThresholds={pidThresholds}
            sensorRulesMap={sensorRulesMap}
            latest={mergedLatest}
            durationText={st3DurationText}
            durationActive={isSt3TimerRunning}
            durationCount={st3DurationCount}
            onOpenListDuration={() => {
              setDurationModalOpen(true);
              void fetchSt3Durations();
            }}
          />
        ) : (
          <div className="flex items-center justify-center h-full text-slate-400">
            Diagram untuk {unitId} belum tersedia.
          </div>
        )}
      </PidPageTemplate>

      {isCooling && (
        <St3DurationModal
          open={durationModalOpen}
          unitId={unitId}
          machineName={machine.name}
          currentProcess={currentSt3Process}
          currentLot={currentSt3Lot}
          currentJumoPieces={currentSt3JumoPieces}
          currentJumoBatchNumber={st3JumoBatchNumber}
          liveDurationSeconds={liveSt3DurationSeconds}
          isTimerRunning={isSt3TimerRunning}
          activeSession={activeSt3Session}
          batches={st3Batches}
          sessions={st3Sessions}
          loading={st3DurationLoading}
          onRefresh={() => void fetchSt3Durations()}
          onClose={() => setDurationModalOpen(false)}
        />
      )}
    </>
  );
}