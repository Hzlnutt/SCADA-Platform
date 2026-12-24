import { useEffect, useMemo, useRef, useState } from "react";
import { useOutletContext, Link } from "react-router-dom";
import { usePageActive } from "../../hooks/usePageActive";
import { Line } from "react-chartjs-2";
import { getUnitById } from "../../data/machines";
import { useTelemetryStore } from "../../store/telemetry.store";
import { useSystemStore } from "../../store/system.store";
import type { MachineOutletContext } from "./MachineLayout";
import "../../components/charts/chartjs";
import {
  createPltsExternalTooltipHandler,
  destroyPltsExternalTooltip
} from "../../components/electricity/pltsWeatherChart";
import { DEFAULT_HVAC_CONFIG, getDefaultEqConfigs, getDefaultSensorConfigs } from "../../data/equipment";
import type { HvacConfig } from "../../data/equipment";

import { useMachineConfig } from "../../hooks/useMachineConfig";
import { getSocket } from "../../services/socket.service";
import { getJson, postJson } from "../../services/api.client";
import Warehouse7Dashboard from "./Warehouse7Dashboard";

export default function MachineOverview() {
  const isPageActive = usePageActive();
  const { unitId } = useOutletContext<MachineOutletContext>();
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const latest = useTelemetryStore((state) => state.latest);

  const { machines, categories } = useMachineConfig();
  const machineConfig = machines?.find((m) => m.id === unitId);
  const category = categories?.find((c) => c._id === machineConfig?.categoryId || c.id === machineConfig?.categoryId);

  // Subscribe dynamically to socket tags when the unit changes
  useEffect(() => {
    const socket = getSocket();
    const tagIds: string[] = [];
    if (machineConfig && machineConfig.apiBindings) {
      tagIds.push(...Object.values(machineConfig.apiBindings).filter(Boolean));
    }
    if (unitId === "cooling-water-1") {
      tagIds.push(
        "cooling-water/fan_status_1", "cooling-water/fan_status_2", "cooling-water/fan_status_3",
        "cooling-water/motor_status_1", "cooling-water/motor_status_2", "cooling-water/motor_status_3",
        "cooling-water/pressure_1", "cooling-water/pressure_2", "cooling-water/pressure_3",
        "cooling-water/basin_lvl",
        "cooling-water/eq_status_du03", "cooling-water/eq_press_du03",
        "cooling-water/eq_status_bp03", "cooling-water/eq_press_bp03",
        "cooling-water/eq_status_prep03", "cooling-water/eq_press_prep03",
        "cooling-water/eq_status_st03", "cooling-water/eq_press_st03",
        "cooling-water/eq_status_washing", "cooling-water/eq_press_washing",
        "cooling-water/ambient_temp", "cooling-water/ambient_humidity", "cooling-water/ambient_illuminance",
        "cooling-water/ct3_vibra_motor", "cooling-water/p11_vib_peak_speed",
        "cooling-water/p11_vib_x_speed", "cooling-water/p11_vib_y_speed", "cooling-water/p11_vib_z_speed",
        "cooling-water/p11_vib_x_accel", "cooling-water/p11_vib_y_accel", "cooling-water/p11_vib_z_accel",
        "cooling-water/p11_vib_x_disp", "cooling-water/p11_vib_y_disp", "cooling-water/p11_vib_z_disp",
        "cooling-water/p11_temp",
        "cooling-water/eq_vib_st03", "cooling-water/p3_vib_peak_speed",
        "cooling-water/p3_vib_x_speed", "cooling-water/p3_vib_y_speed", "cooling-water/p3_vib_z_speed",
        "cooling-water/p3_vib_x_accel", "cooling-water/p3_vib_y_accel", "cooling-water/p3_vib_z_accel",
        "cooling-water/p3_vib_x_disp", "cooling-water/p3_vib_y_disp", "cooling-water/p3_vib_z_disp",
        "cooling-water/p3_temp"
      );
    }
    if (tagIds.length > 0) {
      socket.emit("telemetry:subscribe", { tagIds });
    }
  }, [machineConfig, unitId]);

  if (unitId === "hvac-qc-retained-sample") {
    return (
      <HvacOverview
        unitId={unitId}
        theme={theme}
        isDark={isDark}
        machineConfig={machineConfig}
        category={category}
      />
    );
  }

  if (unitId === "hvac-wh-7") {
    return <Warehouse7Dashboard />;
  }

  return (
    <StandardMachineOverview
      unitId={unitId}
      theme={theme}
      isDark={isDark}
      machineConfig={machineConfig}
      category={category}
    />
  );
}

const INITIAL_ALARMS = [
  { id: "1", timestamp: "08:42:11", description: "Reference Room Temp High (42.4°C)", equipment: "AHU-02", status: "Active" },
  { id: "2", timestamp: "08:31:05", description: "CU-03B Compressor Trip", equipment: "AHU-03 / CU-03B", status: "Active" },
  { id: "3", timestamp: "07:58:44", description: "Pre-Filter Differential Pressure High", equipment: "AHU-02", status: "Resolved" },
  { id: "4", timestamp: "07:12:03", description: "Humidifier water tank level low", equipment: "AHU-03", status: "Resolved" },
  { id: "5", timestamp: "06:20:18", description: "AHU-01 switched to Auto Mode", equipment: "AHU-01", status: "Resolved" }
];

const TAG_KEY_TO_API_JSON_KEY: Record<string, string> = {
  "cooling-water/supply_temp": "Scaled_Temp_Tank_Colling3_Supp",
  "cooling-water/return_temp": "Scaled_Temp_Tank_Colling3_Return",
  "cooling-water/pressure_1": "Scaled_Press_CT_P1",
  "cooling-water/pressure_2": "Scaled_Press_CT_P2",
  "cooling-water/pressure_3": "Scaled_Press_CT3_P11",
  "cooling-water/eq_press_bp03": "Scaled_Press_BP",
  "cooling-water/eq_press_du03": "Scaled_Press_DUU3",
  "cooling-water/eq_temp_du03": "Scaled_Temp_DU",
  "cooling-water/eq_press_prep03": "Scaled_Press_PrepU3",
  "cooling-water/eq_temp_prep03": "Scaled_Tempt_Prep3_Return",
  "cooling-water/eq_press_st03": "Scaled_Press_ST3",
  "cooling-water/eq_press_washing": "Scaled_Press_Washing",
  "cooling-water/eq_temp_washing": "Scaled_Temp_Washing",
  "cooling-water/eq_temp_st03_supply": "Scaled_Temp_ST3_Supply",
  "cooling-water/st3_return_temp": "Scaled_Temp_ST3_Return",
  "cooling-water/st3_heating": "Status_Machine__Heating_ST3",
  "cooling-water/st3_cooling": "Status_Machine__Cooling_ST3",
  "cooling-water/st3_steril": "Status_Machine__Steril_ST3",
  "cooling-water/jumo_pieces": "Jumo_Pieces",
  "cooling-water/basin_lvl": "Scaled_Level_tank_cooling3",
  "cooling-water/cooling_tank_level": "Scaled_Level_tank_cooling3",
  "cooling-water/ambient_temp": "7_Ambi_Temp0",
  "cooling-water/ambient_humidity": "7_Ambi_Humy0",
  "cooling-water/ambient_illuminance": "7_Ambi_Iluminance0",
  "cooling-water/ct3_vibra_motor": "1_P11_X_Speed0_Scale",
  "cooling-water/p11_vib_x_speed": "1_P11_X_Speed0_Scale",
  "cooling-water/p11_vib_y_speed": "1_P11_Y_Speed0_Scale",
  "cooling-water/p11_vib_z_speed": "1_P11_Z_Speed0_Scale",
  "cooling-water/p11_vib_x_accel": "1_P11_X_Acceleration0_Scale",
  "cooling-water/p11_vib_y_accel": "1_P11_Y_Acceleration0_Scale",
  "cooling-water/p11_vib_z_accel": "1_P11_Z_Acceleration0_Scale",
  "cooling-water/p11_vib_x_disp": "1_P11_X_Displacement0_Scale",
  "cooling-water/p11_vib_y_disp": "1_P11_Y_Displacement0_Scale",
  "cooling-water/p11_vib_z_disp": "1_P11_Z_Displacement0_Scale",
  "cooling-water/p11_temp": "1_P11_Temperature0_Scale",
  "cooling-water/eq_vib_st03": "1_P3_X_Speed0_Scale",
  "cooling-water/p3_vib_x_speed": "1_P3_X_Speed0_Scale",
  "cooling-water/p3_vib_y_speed": "1_P3_Y_Speed0_Scale",
  "cooling-water/p3_vib_z_speed": "1_P3_Z_Speed0_Scale",
  "cooling-water/p3_vib_x_accel": "1_P3_X_Acceleration0_Scale",
  "cooling-water/p3_vib_y_accel": "1_P3_Y_Acceleration0_Scale",
  "cooling-water/p3_vib_z_accel": "1_P3_Z_Acceleration0_Scale",
  "cooling-water/p3_vib_x_disp": "1_P3_X_Displacement0_Scale",
  "cooling-water/p3_vib_y_disp": "1_P3_Y_Displacement0_Scale",
  "cooling-water/p3_vib_z_disp": "1_P3_Z_Displacement0_Scale",
  "cooling-water/p3_temp": "1_P3_Temperature0_Scale",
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
  "cooling-water/cooling_tank_tds": "Scaled_TDS_Tank_Cooling",
  "cooling-water/cooling_tank_ph": "Scaled_PH_Tank_Cooling",
  "cooling-water/makeup_wtr_tds": "Scaled_TDS_Makeup",
  "cooling-water/makeup_wtr_ph": "Scaled_PH_Makeup",
  "cooling-water/makeup_wtr_vol": "Scaled_Vol_Makeup",
  "cooling-water/blowdown_vol": "Scaled_Vol_Blowdown",
  "boiler-5/flowmeter_gas": "flowmeterGas",
  "boiler-5/flowmeter_gas_view": "flowmeterGasView",
  "boiler-5/gas_total": "gasTotal",
  "boiler-5/press_steam_b5": "pressSteamB5",
  "boiler-5/temp_steam_b5": "tempSteamB5",
  "boiler-5/flow_steam_b5": "flowSteamB5",
  "boiler-5/total_steam_b5": "totalSteamB5",
  "boiler-5/boiler_pressure": "boilerPressure",
  "boiler-5/header_pressure": "headerPressure",
  "boiler-5/boiler_level": "boilerLevel",
  "boiler-5/status_burner": "statusBurner",
  "boiler-5/burner_on": "burnerOn",
  "boiler-5/burner_trouble": "burnerTrouble",
  "boiler-5/burner_running_hour": "burnerRunningHour",
  "boiler-5/boiler_running_hour": "boilerRunningHour",
};

function StandardMachineOverview({
  unitId,
  theme,
  isDark,
  machineConfig,
  category
}: {
  unitId: string;
  theme: string;
  isDark: boolean;
  machineConfig?: any;
  category?: any;
}) {
  const isPageActive = usePageActive();
  const machine = getUnitById(unitId);
  const groupId = machine?.groupId || "cooling-water-system";
  const latest = useTelemetryStore((state) => state.latest);

  const isOfflineVal = (val: any) =>
    val === null || val === undefined || val === "API TIDAK TERKIRIM" || val === "Belum Ada API" || val === "Gagal Polling API" || val === "xx";

  // Sub-tab selection: 'telemetry' or 'process'
  const [subTab, setSubTab] = useState<"telemetry" | "process">("telemetry");
  const [dbAlarms, setDbAlarms] = useState<any[]>([]);

  const [apiSourceUrls, setApiSourceUrls] = useState<Record<string, string>>({});
  const [jsonKeyMap, setJsonKeyMap] = useState<Record<string, string>>({});

  // Reset and sync API sources from LocalStorage/Postgres when unitId changes
  useEffect(() => {
    const isBoiler5Unit = unitId === "boiler-5" || unitId === "boiler-factory-2";
    const defaultMap: Record<string, string> = {};
    if (unitId.startsWith("cooling-water")) {
      const defaultUrl = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/cooling3";
      const sensorList = getDefaultSensorConfigs(unitId);
      sensorList.forEach((s) => {
        defaultMap[s.tagKey] = defaultUrl;
      });
    } else if (isBoiler5Unit) {
      const defaultUrl = "boiler_gas_consumption";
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
          if (typeof val === "string" && (!isBoiler5Unit || key.startsWith("boiler-5/"))) {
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
            if (row.tagKey && row.jsonKey && (!isBoiler5Unit || row.tagKey.startsWith("boiler-5/"))) {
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
    getJson<{ success: boolean; sources: Record<string, string> | null; rows?: any[] | null }>(
      `/config/api-sources-map?unitId=${unitId}`
    )
      .then((res) => {
        if (res && res.success) {
          const hasValidBoilerSources =
            !isBoiler5Unit ||
            (res.sources && Object.keys(res.sources).some((k) => k.startsWith("boiler-5/")));
          if (res.sources && hasValidBoilerSources) {
            setApiSourceUrls((prev) => ({ ...defaultMap, ...prev, ...res.sources }));
            localStorage.setItem(`scada.config.api_sources.${unitId}`, JSON.stringify({ ...defaultMap, ...res.sources }));
          }
          const hasValidBoilerRows =
            !isBoiler5Unit ||
            (Array.isArray(res.rows) && res.rows.some((r: any) => r.tagKey?.startsWith("boiler-5/")));
          if (res.rows && hasValidBoilerRows) {
            localStorage.setItem(`scada.config.api_sources_list.${unitId}`, JSON.stringify(res.rows));
            const map: Record<string, string> = {};
            res.rows.forEach((row: any) => {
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

  useEffect(() => {
    let isMounted = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fetchActiveApiData = async () => {
      if (!isPageActive || inFlight) return;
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
              console.error(`Live API poll error on overview for URL ${url}:`, err);
              aggregatedData[url] = null;
            }
          })
        );

        if (isMounted) {
          setApiLiveData(aggregatedData);
        }
      } finally {
        inFlight = false;
        if (isMounted) {
          timer = setTimeout(fetchActiveApiData, 1000);
        }
      }
    };

    fetchActiveApiData();
    return () => {
      isMounted = false;
      if (timer) clearTimeout(timer);
    };
  }, [apiSourceUrls, isPageActive]);

  useEffect(() => {
    setSubTab("telemetry");
  }, [unitId]);

  const fetchDbAlarms = () => {
    if (!isPageActive) return;
    getJson<{ data: any[] }>(`/alarms/active?unit=${unitId}&limit=5`)
      .then((res: { data: any[] }) => {
        if (res && res.data) {
          setDbAlarms(res.data.map((item: any) => ({
            id: String(item.id),
            timestamp: new Date(item.lastTs).toLocaleTimeString("en-US", { hour12: false }),
            description: item.message,
            equipment: item.tagId,
            status: item.status
          })));
        }
      })
      .catch((err: Error) => console.error("Failed to load active alarms for overview:", err));
  };

  useEffect(() => {
    fetchDbAlarms();
    const interval = setInterval(fetchDbAlarms, 6000);
    return () => clearInterval(interval);
  }, [unitId, isPageActive]);

  const eqConfigs = useMemo(() => {
    let configs = getDefaultEqConfigs(unitId);
    const savedEq = localStorage.getItem(`scada.config.eq.${unitId}`);
    if (savedEq) {
      try {
        configs = JSON.parse(savedEq);
      } catch (e) {}
    }
    return configs;
  }, [unitId]);

  const dynamicAlarms = useMemo(() => {
    return eqConfigs
      .filter((item) => item.enableAlert && (item.runHoursBeforeMaintenance ?? item.baseline) >= item.highLimit)
      .map((item) => ({
        id: `maint-overdue-${item.tagKey}`,
        timestamp: "08:00:00",
        description: `Maintenance Overdue: ${item.tagName} (${(item.runHoursBeforeMaintenance ?? item.baseline).toLocaleString()} / ${item.highLimit.toLocaleString()} hrs)`,
        equipment: item.tagKey,
        operatorAction: "",
        status: "Active" as const,
        rtn: "—",
        operatorName: "",
        approverName: ""
      }));
  }, [eqConfigs]);

  const allActiveAlarms = useMemo(() => {
    return [...dynamicAlarms, ...dbAlarms];
  }, [dbAlarms, dynamicAlarms]);

  // Load sensor configurations from Configuration page (local storage or default)
  const sensorConfigs = useMemo(() => {
    let configs = getDefaultSensorConfigs(unitId);
    const savedSensor =
      localStorage.getItem(`scada.config.${unitId}`) ||
      localStorage.getItem(`scada.config.sensor.${unitId}`);
    if (savedSensor) {
      try {
        const parsed = JSON.parse(savedSensor);
        const isBoiler5Unit = unitId === "boiler-5" || unitId === "boiler-factory-2";
        if (
          Array.isArray(parsed) &&
          parsed.length > 0 &&
          (!isBoiler5Unit || parsed.some((r: any) => r.tagKey?.startsWith("boiler-5/")))
        ) {
          configs = parsed;
        }
      } catch (e) {}
    }
    return configs;
  }, [unitId]);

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
          }
          return;
        }

        if (!url || !url.trim()) return;

        let jsonKey = jsonKeyMap[tagKey] || TAG_KEY_TO_API_JSON_KEY[tagKey] || tagKey.split("/")[1];
        let val = apiLiveData[url]?.[jsonKey];
        if (val === undefined && jsonKey && apiLiveData[url]) {
          if (jsonKey === "Scaled_Temp_Tank_Cooling3_Supp") val = apiLiveData[url]?.["Scaled_Temp_Tank_Colling3_Supp"];
          else if (jsonKey === "Scaled_Temp_Tank_Colling3_Supp") val = apiLiveData[url]?.["Scaled_Temp_Tank_Cooling3_Supp"];
          else if (jsonKey === "Scaled_Temp_Tank_Cooling3_Return") val = apiLiveData[url]?.["Scaled_Temp_Tank_Colling3_Return"];
          else if (jsonKey === "Scaled_Temp_Tank_Colling3_Return") val = apiLiveData[url]?.["Scaled_Temp_Tank_Cooling3_Return"];
          else if (jsonKey === "Scaled_Press_DUU3") val = apiLiveData[url]?.["Scaled_Press_DU3"];
          else if (jsonKey === "Scaled_Press_PrepU3") val = apiLiveData[url]?.["Scaled_Press_Prep3"];
        }

        if (val !== undefined && val !== null) {
          merged[tagKey] = {
            ts: new Date().toISOString(),
            value: val,
            quality: "good",
            meta: { tagId: tagKey }
          };
        } else if (apiLiveData[url] === null) {
          merged[tagKey] = {
            ts: new Date().toISOString(),
            value: "Gagal Polling API",
            quality: "bad",
            meta: { tagId: tagKey }
          };
        }
      });
    }
    return merged;
  }, [latest, apiSourceUrls, apiLiveData, unitId, jsonKeyMap]);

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

  // Dynamic baselines from config (localStorage)
  const baselines = useMemo(() => {
    const defaultBaselines: Record<string, number> = {
      SPLY_WTR_TEMP: 31.0,
      SPLY_WTR_TDS: 300.0,
      SPLY_WTR_PH: 7.0,
      SPLY_WTR_FLOW: 400.0,
      RTN_WTR_TEMP: 40.0,
      MAKEUP_WTR_TDS: 150.0,
      MAKEUP_WTR_PH: 7.0,
      AMBIENT_HUMIDITY: 70.0
    };

    const saved = localStorage.getItem(`scada.config.${unitId}`);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        const mapped: Record<string, number> = {};
        parsed.forEach((row: any) => {
          mapped[row.tagKey] = row.baseline;
        });
        return { ...defaultBaselines, ...mapped };
      } catch (e) {
        // use default
      }
    }
    return defaultBaselines;
  }, [unitId]);

  // Simulated live telemetry state with slight random drift
  // Simulated live telemetry state with slight random drift
  const [liveDataState, setLiveDataState] = useState({
    supplyTemp: 29.9,
    returnTemp: 39.9,
    ambientTemp: 31.9,
    ctEfficiency: 95.2,
    totalEnergy: 284780,

    supplyTds: 275,
    supplyPh: 7.0,
    supplyFlow: 399.9,
    makeupVol: 35.8,
    makeupTds: 175, // above baseline 150
    makeupPh: 7.2,
    makeupTemp: 32.2,
    ambientHumidity: 68.9,
    blowdownVol: 15.3,

    ct1: { fanStatus: true, fanSpeed: 1415, motorStatus: true, motorCurrent: 41.2, motorPower: 22.3, flow: 120, pressure: 2.26, vibration: 1.75, vibraFan: 1.75, vibraMotor: 1.85, basinTemp: 28.3, runningHours: 5234 },
    ct2: { fanStatus: true, fanSpeed: 1412, motorStatus: true, motorCurrent: 40.8, motorPower: 22.1, flow: 119, pressure: 2.24, vibration: 1.72, vibraFan: 1.72, vibraMotor: 1.81, basinTemp: 28.1, runningHours: 5234 },
    ct3: { fanStatus: true, fanSpeed: 1418, motorStatus: true, motorCurrent: 41.5, motorPower: 22.5, flow: 121, pressure: 2.28, vibration: 1.78, vibraFan: 1.78, vibraMotor: 1.89, basinTemp: 28.5, runningHours: 5234 },

    coolingTank: { ph: 7.1, tds: 826.6, cond: 1350.5, lvl: 74.9, temp: 29.0 },
    makeupWater: { ph: 7.0, tds: 320.0, flow: 2.4, vol: 45.2 },
    dosingA: { status: "Injecting", flow: 1.2, hrs: 2345, cons: 15.6 },
    dosingB: { status: "Standby", flow: 0.0, hrs: 1890, cons: 12.3 },
    blowdown: { status: "Active", flow: 0.7, vol: 12.8 },

    equipment: [
      { area: "DU-03", status: "Running", flow: 43.9, press: 3.22, curr: 26.7, pow: 15.1, hrs: 6789, vib: 1.8, temp: 38.2, maint: "Good" },
      { area: "BP-03", status: "Running", flow: 38.5, press: 2.75, curr: 20.2, pow: 10.6, hrs: 5432, vib: 1.5, temp: 35.4, maint: "Good" },
      { area: "PREP-03", status: "Running", flow: 33.7, press: 2.36, curr: 19.5, pow: 10.5, hrs: 4321, vib: 2.4, temp: 42.1, maint: "Warning" },
      { area: "ST-03", status: "Standby", flow: 0.0, press: 0.00, curr: 0.0, pow: 0.0, hrs: 3456, vib: 0.1, temp: 28.5, maint: "Good" },
      { area: "WASHING", status: "Running", flow: 10.3, press: 2.02, curr: 10.8, pow: 7.1, hrs: 2789, vib: 1.2, temp: 33.1, maint: "Good" },
      { area: "MINI LAB", status: "Running", flow: 7.2, press: 1.61, curr: 5.5, pow: 3.3, hrs: 1567, vib: 0.9, temp: 30.4, maint: "Good" }
    ]
  });

  const liveData = useMemo(() => {
    if (unitId.startsWith("cooling-water")) {
      const getApiVal = (tagKey: string) => {
        if (tagKey === "cooling-water/delta_temp") {
          const retKey = jsonKeyMap["cooling-water/return_temp"] || TAG_KEY_TO_API_JSON_KEY["cooling-water/return_temp"];
          const suppKey = jsonKeyMap["cooling-water/supply_temp"] || TAG_KEY_TO_API_JSON_KEY["cooling-water/supply_temp"];
          const retUrl = apiSourceUrls["cooling-water/return_temp"] || "";
          const suppUrl = apiSourceUrls["cooling-water/supply_temp"] || "";
          if ((retUrl && apiLiveData[retUrl] === null) || (suppUrl && apiLiveData[suppUrl] === null)) {
            return "Gagal Polling API";
          }
          const retVal = retKey && retUrl ? (apiLiveData[retUrl]?.[retKey] ?? apiLiveData[retUrl]?.[retKey === "Scaled_Temp_Tank_Cooling3_Return" ? "Scaled_Temp_Tank_Colling3_Return" : retKey]) : undefined;
          const suppVal = suppKey && suppUrl ? (apiLiveData[suppUrl]?.[suppKey] ?? apiLiveData[suppUrl]?.[suppKey === "Scaled_Temp_Tank_Cooling3_Supp" ? "Scaled_Temp_Tank_Colling3_Supp" : suppKey]) : undefined;
          if (typeof retVal === "number" && typeof suppVal === "number") {
            return Number((retVal - suppVal).toFixed(2));
          }
          const storeRet = mergedLatest["cooling-water/return_temp"]?.value;
          const storeSupp = mergedLatest["cooling-water/supply_temp"]?.value;
          if (typeof storeRet === "number" && typeof storeSupp === "number") {
            return Number((storeRet - storeSupp).toFixed(2));
          }
          return "xx";
        }

        // ISO 10816-3 peak vibration speed (max of X, Y, Z) for CT-3 Motor (P11) and ST-3 Motor (P3)
        if (tagKey === "cooling-water/ct3_vibra_motor" || tagKey === "cooling-water/eq_vib_st03") {
          const prefix = tagKey === "cooling-water/ct3_vibra_motor" ? "1_P11" : "1_P3";
          const coolingUrl =
            apiSourceUrls[tagKey] ||
            apiSourceUrls["cooling-water/supply_temp"] ||
            Object.values(apiSourceUrls).find((u) => u.includes("cooling3")) ||
            "";
          const rawObj = coolingUrl ? apiLiveData[coolingUrl] : undefined;
          if (rawObj && typeof rawObj === "object") {
            const axes = [
              rawObj[`${prefix}_X_Speed0_Scale`],
              rawObj[`${prefix}_Y_Speed0_Scale`],
              rawObj[`${prefix}_Z_Speed0_Scale`]
            ].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
            if (axes.length > 0) return Number(Math.max(...axes).toFixed(2));
          }
          const sockVal = latest[tagKey]?.value;
          if (typeof sockVal === "number" && Number.isFinite(sockVal)) {
            return Number(sockVal.toFixed(2));
          }
          if (coolingUrl && apiLiveData[coolingUrl] === null) return "Gagal Polling API";
          return coolingUrl ? "xx" : "Belum Ada API";
        }

        const url = apiSourceUrls[tagKey] || "";
        const jsonKey = jsonKeyMap[tagKey] || TAG_KEY_TO_API_JSON_KEY[tagKey] || tagKey.split("/")[1];
        if (url.trim() && jsonKey) {
          if (apiLiveData[url] === null) {
            const sockVal = latest[tagKey]?.value;
            if (sockVal !== undefined && sockVal !== null) return sockVal;
            return "Gagal Polling API";
          }
          const val = apiLiveData[url]?.[jsonKey];
          if (val !== undefined && val !== null) return val;
        }
        // Fallback to live Socket.IO telemetry stream (handles newly added API sensors before DB config cache updates)
        const sockPoint = latest[tagKey];
        if (sockPoint && sockPoint.quality === "good" && sockPoint.value !== undefined && sockPoint.value !== null && sockPoint.value !== "") {
          return sockPoint.value;
        }
        if (!url.trim()) return "Belum Ada API";
        return "xx";
      };

      const readRawCoolingNum = (rawKey: string, sockTagKey: string): number | null => {
        const coolingUrl =
          apiSourceUrls["cooling-water/supply_temp"] ||
          Object.values(apiSourceUrls).find((u) => u.includes("cooling3")) ||
          "";
        const rawVal = coolingUrl ? apiLiveData[coolingUrl]?.[rawKey] : undefined;
        if (typeof rawVal === "number" && Number.isFinite(rawVal)) return Number(rawVal.toFixed(2));
        const sockVal = latest[sockTagKey]?.value;
        if (typeof sockVal === "number" && Number.isFinite(sockVal)) return Number(sockVal.toFixed(2));
        return null;
      };

      const formatStatus = (tagKey: string) => {
        const val = getApiVal(tagKey);
        if (val === "Belum Ada API") return "Belum Ada API";
        if (val === "Gagal Polling API") return "Gagal Polling API";
        if (val === "xx") return "xx";
        if (typeof val === "number") return val === 1 ? "Running" : "Stopped";
        if (typeof val === "boolean") return val ? "Running" : "Stopped";
        if (typeof val === "string") {
          const upper = val.toUpperCase();
          if (upper === "ON" || upper === "RUNNING" || upper === "1" || upper === "TRUE") return "Running";
          if (upper === "OFF" || upper === "STOPPED" || upper === "0" || upper === "FALSE") return "Stopped";
        }
        return String(val);
      };

      const formatStatusOnOff = (tagKey: string) => {
        const val = getApiVal(tagKey);
        if (val === "Belum Ada API") return "Belum Ada API";
        if (val === "Gagal Polling API") return "Gagal Polling API";
        if (val === "xx") return "xx";
        if (typeof val === "number") return val === 1 ? "ON" : "OFF";
        if (typeof val === "boolean") return val ? "ON" : "OFF";
        if (typeof val === "string") {
          const upper = val.toUpperCase();
          if (upper === "ON" || upper === "RUNNING" || upper === "1" || upper === "TRUE") return "ON";
          if (upper === "OFF" || upper === "STOPPED" || upper === "0" || upper === "FALSE") return "OFF";
        }
        return String(val);
      };

      const formatNum = (tagKey: string) => {
        const val = getApiVal(tagKey);
        if (val === "Belum Ada API") return "Belum Ada API";
        if (val === "Gagal Polling API") return "Gagal Polling API";
        if (val === "xx") return "xx";
        const num = Number(val);
        if (isNaN(num)) return val;
        return num;
      };

      const p11Vib = {
        x: readRawCoolingNum("1_P11_X_Speed0_Scale", "cooling-water/p11_vib_x_speed"),
        y: readRawCoolingNum("1_P11_Y_Speed0_Scale", "cooling-water/p11_vib_y_speed"),
        z: readRawCoolingNum("1_P11_Z_Speed0_Scale", "cooling-water/p11_vib_z_speed"),
        temp: readRawCoolingNum("1_P11_Temperature0_Scale", "cooling-water/p11_temp")
      };
      const p3Vib = {
        x: readRawCoolingNum("1_P3_X_Speed0_Scale", "cooling-water/p3_vib_x_speed"),
        y: readRawCoolingNum("1_P3_Y_Speed0_Scale", "cooling-water/p3_vib_y_speed"),
        z: readRawCoolingNum("1_P3_Z_Speed0_Scale", "cooling-water/p3_vib_z_speed"),
        temp: readRawCoolingNum("1_P3_Temperature0_Scale", "cooling-water/p3_temp")
      };

      return {
        supplyTemp: formatNum("cooling-water/supply_temp"),
        returnTemp: formatNum("cooling-water/return_temp"),
        ambientTemp: formatNum("cooling-water/ambient_temp"),
        ambientIlluminance: formatNum("cooling-water/ambient_illuminance"),
        ctEfficiency: formatNum("cooling-water/ct_efficiency"),
        totalEnergy: formatNum("cooling-water/total_energy"),
        supplyFlow: formatNum("cooling-water/supply_flow"),
        supplyTds: formatNum("cooling-water/cooling_tank_tds"),
        supplyPh: formatNum("cooling-water/cooling_tank_ph"),
        ambientHumidity: formatNum("cooling-water/ambient_humidity"),
        makeupVol: formatNum("cooling-water/makeup_wtr_vol"),
        makeupTds: formatNum("cooling-water/makeup_wtr_tds"),
        makeupPh: formatNum("cooling-water/makeup_wtr_ph"),
        blowdownVol: formatNum("cooling-water/blowdown_vol"),
        ct1: {
          fanStatus: formatStatusOnOff("cooling-water/fan_status_1"),
          fanSpeed: formatNum("cooling-water/ct1_fan_speed"),
          motorStatus: formatStatusOnOff("cooling-water/motor_status_1"),
          motorCurrent: formatNum("cooling-water/ct1_motor_current"),
          motorPower: formatNum("cooling-water/ct1_motor_power"),
          flow: formatNum("cooling-water/ct1_flow"),
          pressure: formatNum("cooling-water/pressure_1"),
          vibration: formatNum("cooling-water/ct1_vibra_fan"),
          vibraFan: formatNum("cooling-water/ct1_vibra_fan"),
          vibraMotor: formatNum("cooling-water/ct1_vibra_motor"),
          vibraAxes: null as { x: number | null; y: number | null; z: number | null; temp: number | null } | null,
          basinTemp: formatNum("cooling-water/ct1_basin_temp"),
          runningHours: formatNum("cooling-water/ct1_running_hours"),
          sirkCurrent: formatNum("cooling-water/ct1_sirk_current")
        },
        ct2: {
          fanStatus: formatStatusOnOff("cooling-water/fan_status_2"),
          fanSpeed: formatNum("cooling-water/ct2_fan_speed"),
          motorStatus: formatStatusOnOff("cooling-water/motor_status_2"),
          motorCurrent: formatNum("cooling-water/ct2_motor_current"),
          motorPower: formatNum("cooling-water/ct2_motor_power"),
          flow: formatNum("cooling-water/ct2_flow"),
          pressure: formatNum("cooling-water/pressure_2"),
          vibration: formatNum("cooling-water/ct2_vibra_fan"),
          vibraFan: formatNum("cooling-water/ct2_vibra_fan"),
          vibraMotor: formatNum("cooling-water/ct2_vibra_motor"),
          vibraAxes: null as { x: number | null; y: number | null; z: number | null; temp: number | null } | null,
          basinTemp: formatNum("cooling-water/ct2_basin_temp"),
          runningHours: formatNum("cooling-water/ct2_running_hours"),
          sirkCurrent: formatNum("cooling-water/ct2_sirk_current")
        },
        ct3: {
          fanStatus: formatStatusOnOff("cooling-water/fan_status_3"),
          fanSpeed: formatNum("cooling-water/ct3_fan_speed"),
          motorStatus: formatStatusOnOff("cooling-water/motor_status_3"),
          motorCurrent: formatNum("cooling-water/ct3_motor_current"),
          motorPower: formatNum("cooling-water/ct3_motor_power"),
          flow: formatNum("cooling-water/ct3_flow"),
          pressure: formatNum("cooling-water/pressure_3"),
          vibration: formatNum("cooling-water/ct3_vibra_fan"),
          vibraFan: formatNum("cooling-water/ct3_vibra_fan"),
          vibraMotor: formatNum("cooling-water/ct3_vibra_motor"),
          vibraAxes: p11Vib,
          basinTemp: formatNum("cooling-water/ct3_basin_temp"),
          runningHours: formatNum("cooling-water/ct3_running_hours"),
          sirkCurrent: formatNum("cooling-water/ct3_sirk_current")
        },
        coolingTank: {
          ph: formatNum("cooling-water/cooling_tank_ph"),
          tds: formatNum("cooling-water/cooling_tank_tds"),
          cond: formatNum("cooling-water/supply_wtr_cond"),
          lvl: formatNum("cooling-water/basin_lvl"),
          temp: formatNum("cooling-water/supply_temp")
        },
        makeupWater: {
          ph: formatNum("cooling-water/makeup_wtr_ph"),
          tds: formatNum("cooling-water/makeup_wtr_tds"),
          flow: formatNum("cooling-water/makeup_wtr_flow"),
          vol: formatNum("cooling-water/makeup_wtr_vol")
        },
        dosingA: {
          status: formatStatusOnOff("cooling-water/dosing_a_status"),
          flow: formatNum("cooling-water/dosing_a_flow"),
          hrs: formatNum("cooling-water/dosing_a_hrs"),
          cons: formatNum("cooling-water/dosing_a_cons")
        },
        dosingB: {
          status: formatStatusOnOff("cooling-water/dosing_b_status"),
          flow: formatNum("cooling-water/dosing_b_flow"),
          hrs: formatNum("cooling-water/dosing_b_hrs"),
          cons: formatNum("cooling-water/dosing_b_cons")
        },
        blowdown: {
          status: formatStatusOnOff("cooling-water/blowdown_status"),
          flow: formatNum("cooling-water/blowdown_flow"),
          vol: formatNum("cooling-water/blowdown_vol")
        },
        equipment: [
          { area: "DU-03", status: formatStatus("cooling-water/eq_status_du03"), flow: formatNum("cooling-water/eq_flow_du03"), press: formatNum("cooling-water/eq_press_du03"), curr: formatNum("cooling-water/eq_curr_du03"), pow: formatNum("cooling-water/eq_pow_du03"), vib: formatNum("cooling-water/eq_vib_du03"), temp: formatNum("cooling-water/eq_temp_du03"), hrs: formatNum("cooling-water/eq_hrs_du03"), maint: formatStatus("cooling-water/eq_maint_du03") },
          { area: "BP-03", status: formatStatus("cooling-water/eq_status_bp03"), flow: formatNum("cooling-water/eq_flow_bp03"), press: formatNum("cooling-water/eq_press_bp03"), curr: formatNum("cooling-water/eq_curr_bp03"), pow: formatNum("cooling-water/eq_pow_bp03"), vib: formatNum("cooling-water/eq_vib_bp03"), temp: formatNum("cooling-water/eq_temp_bp03"), hrs: formatNum("cooling-water/eq_hrs_bp03"), maint: formatStatus("cooling-water/eq_maint_bp03") },
          { area: "PREP 03", status: formatStatus("cooling-water/eq_status_prep03"), flow: formatNum("cooling-water/eq_flow_prep03"), press: formatNum("cooling-water/eq_press_prep03"), curr: formatNum("cooling-water/eq_curr_prep03"), pow: formatNum("cooling-water/eq_pow_prep03"), vib: formatNum("cooling-water/eq_vib_prep03"), temp: formatNum("cooling-water/eq_temp_prep03"), hrs: formatNum("cooling-water/eq_hrs_prep03"), maint: formatStatus("cooling-water/eq_maint_prep03") },
          { area: "S1-03", status: formatStatus("cooling-water/eq_status_st03"), flow: formatNum("cooling-water/eq_flow_st03"), press: formatNum("cooling-water/eq_press_st03"), curr: formatNum("cooling-water/eq_curr_st03"), pow: formatNum("cooling-water/eq_pow_st03"), vib: formatNum("cooling-water/eq_vib_st03"), vibAxes: p3Vib, temp: formatNum("cooling-water/st3_return_temp"), hrs: formatNum("cooling-water/eq_hrs_st03"), maint: formatStatus("cooling-water/eq_maint_st03") },
          { area: "WASHING", status: formatStatus("cooling-water/eq_status_washing"), flow: formatNum("cooling-water/eq_flow_washing"), press: formatNum("cooling-water/eq_press_washing"), curr: formatNum("cooling-water/eq_curr_washing"), pow: formatNum("cooling-water/eq_pow_washing"), vib: formatNum("cooling-water/eq_vib_washing"), temp: formatNum("cooling-water/eq_temp_washing"), hrs: formatNum("cooling-water/eq_hrs_washing"), maint: formatStatus("cooling-water/eq_maint_washing") },
          { area: "MINI LAB", status: formatStatus("cooling-water/eq_status_minilab"), flow: formatNum("cooling-water/eq_flow_minilab"), press: formatNum("cooling-water/eq_press_minilab"), curr: formatNum("cooling-water/eq_curr_minilab"), pow: formatNum("cooling-water/eq_pow_minilab"), vib: formatNum("cooling-water/eq_vib_minilab"), temp: formatNum("cooling-water/eq_temp_minilab"), hrs: formatNum("cooling-water/eq_hrs_minilab"), maint: formatStatus("cooling-water/eq_maint_minilab") }
        ]
      };
    }

    let dynamicSupplyTemp = liveDataState.supplyTemp;
    let dynamicReturnTemp = liveDataState.returnTemp;
    let dynamicSupplyFlow = liveDataState.supplyFlow;
    let dynamicSupplyTds = liveDataState.supplyTds;
    let dynamicSupplyPh = liveDataState.supplyPh;

    if (machineConfig) {
      const tempTag = machineConfig.apiBindings["temp"] || machineConfig.apiBindings["supply_temp"] || "";
      const flowTag = machineConfig.apiBindings["flow"] || machineConfig.apiBindings["supply_flow"] || "";
      const tdsTag = machineConfig.apiBindings["tds"] || machineConfig.apiBindings["supply_tds"] || "";
      const phTag = machineConfig.apiBindings["ph"] || machineConfig.apiBindings["supply_ph"] || "";
      const returnTempTag = machineConfig.apiBindings["return_temp"] || "";

      if (tempTag && typeof latest[tempTag]?.value === "number") {
        dynamicSupplyTemp = latest[tempTag].value;
      }
      if (returnTempTag && typeof latest[returnTempTag]?.value === "number") {
        dynamicReturnTemp = latest[returnTempTag].value;
      }
      if (flowTag && typeof latest[flowTag]?.value === "number") {
        dynamicSupplyFlow = latest[flowTag].value;
      }
      if (tdsTag && typeof latest[tdsTag]?.value === "number") {
        dynamicSupplyTds = latest[tdsTag].value;
      }
      if (phTag && typeof latest[phTag]?.value === "number") {
        dynamicSupplyPh = latest[phTag].value;
      }
    } else {
      const ct1Flow = latest["cooling-water/flow_1"]?.value;
      if (typeof ct1Flow === "number") {
        dynamicSupplyFlow = ct1Flow;
      }
    }

    const ct2Flow = latest["cooling-water/flow_2"]?.value;
    const ct3Flow = latest["cooling-water/flow_3"]?.value;

    const ct1Fan = latest["cooling-water/fan_status_1"]?.value;
    const ct2Fan = latest["cooling-water/fan_status_2"]?.value;
    const ct3Fan = latest["cooling-water/fan_status_3"]?.value;

    const ct1Mtr = latest["cooling-water/motor_status_1"]?.value;
    const ct2Mtr = latest["cooling-water/motor_status_2"]?.value;
    const ct3Mtr = latest["cooling-water/motor_status_3"]?.value;

    const ct1Press = latest["cooling-water/pressure_1"]?.value;
    const ct2Press = latest["cooling-water/pressure_2"]?.value;
    const ct3Press = latest["cooling-water/pressure_3"]?.value;

    const basinLvl = latest["cooling-water/basin_lvl"]?.value;

    const eqPressDu03 = latest["cooling-water/eq_press_du03"]?.value;
    const eqPressBp03 = latest["cooling-water/eq_press_bp03"]?.value;
    const eqPressPrep03 = latest["cooling-water/eq_press_prep03"]?.value;
    const eqPressSt03 = latest["cooling-water/eq_press_st03"]?.value;
    const eqPressWashing = latest["cooling-water/eq_press_washing"]?.value;

    const liveSupplyTemp = latest["cooling-water/supply_temp"]?.value;
    const liveReturnTemp = latest["cooling-water/return_temp"]?.value;
    const liveST3Return = latest["cooling-water/st3_return_temp"]?.value;

    const eqTempDu = latest["cooling-water/eq_temp_du03"]?.value;
    const eqTempPrep = latest["cooling-water/eq_temp_prep03"]?.value;
    const eqTempWashing = latest["cooling-water/eq_temp_washing"]?.value;

    const eqStatusDu03 = latest["cooling-water/eq_status_du03"]?.value;
    const eqStatusBp03 = latest["cooling-water/eq_status_bp03"]?.value;
    const eqStatusPrep03 = latest["cooling-water/eq_status_prep03"]?.value;
    const eqStatusSt03 = latest["cooling-water/eq_status_st03"]?.value;
    const eqStatusWashing = latest["cooling-water/eq_status_washing"]?.value;

    if (unitId === "cooling-water-1") {
      const formatStatus = (val: any) => {
        if (typeof val === "number") return val === 1 ? "ON" : "OFF";
        if (typeof val === "boolean") return val ? "ON" : "OFF";
        return "API TIDAK TERKIRIM";
      };

      const formatPress = (val: any) => {
        return typeof val === "number" ? `${val.toFixed(4)} bar` : "API TIDAK TERKIRIM";
      };

      return {
        supplyTemp: typeof liveSupplyTemp === "number" ? liveSupplyTemp : "API TIDAK TERKIRIM",
        returnTemp: typeof liveReturnTemp === "number" ? liveReturnTemp : "API TIDAK TERKIRIM",
        supplyFlow: "API TIDAK TERKIRIM",
        supplyTds: "API TIDAK TERKIRIM",
        supplyPh: "API TIDAK TERKIRIM",
        ambientTemp: "API TIDAK TERKIRIM",
        ctEfficiency: "API TIDAK TERKIRIM",
        totalEnergy: "API TIDAK TERKIRIM",
        ambientHumidity: "API TIDAK TERKIRIM",
        makeupVol: "API TIDAK TERKIRIM",
        makeupTds: "API TIDAK TERKIRIM",
        makeupPh: "API TIDAK TERKIRIM",
        blowdownVol: "API TIDAK TERKIRIM",
        ct1: {
          fanStatus: formatStatus(ct1Fan),
          fanSpeed: "API TIDAK TERKIRIM",
          motorStatus: formatStatus(ct1Mtr),
          motorCurrent: "API TIDAK TERKIRIM",
          motorPower: "API TIDAK TERKIRIM",
          flow: "API TIDAK TERKIRIM",
          pressure: formatPress(ct1Press),
          vibration: "API TIDAK TERKIRIM",
          vibraFan: "API TIDAK TERKIRIM",
          vibraMotor: "API TIDAK TERKIRIM",
          basinTemp: "API TIDAK TERKIRIM",
          runningHours: "API TIDAK TERKIRIM",
        },
        ct2: {
          fanStatus: formatStatus(ct2Fan),
          fanSpeed: "API TIDAK TERKIRIM",
          motorStatus: formatStatus(ct2Mtr),
          motorCurrent: "API TIDAK TERKIRIM",
          motorPower: "API TIDAK TERKIRIM",
          flow: "API TIDAK TERKIRIM",
          pressure: formatPress(ct2Press),
          vibration: "API TIDAK TERKIRIM",
          vibraFan: "API TIDAK TERKIRIM",
          vibraMotor: "API TIDAK TERKIRIM",
          basinTemp: "API TIDAK TERKIRIM",
          runningHours: "API TIDAK TERKIRIM",
        },
        ct3: {
          fanStatus: formatStatus(ct3Fan),
          fanSpeed: "API TIDAK TERKIRIM",
          motorStatus: formatStatus(ct3Mtr),
          motorCurrent: "API TIDAK TERKIRIM",
          motorPower: "API TIDAK TERKIRIM",
          flow: "API TIDAK TERKIRIM",
          pressure: formatPress(ct3Press),
          vibration: "API TIDAK TERKIRIM",
          vibraFan: "API TIDAK TERKIRIM",
          vibraMotor: "API TIDAK TERKIRIM",
          basinTemp: "API TIDAK TERKIRIM",
          runningHours: "API TIDAK TERKIRIM",
        },
        coolingTank: {
          ph: "API TIDAK TERKIRIM",
          tds: "API TIDAK TERKIRIM",
          cond: "API TIDAK TERKIRIM",
          lvl: typeof basinLvl === "number" ? basinLvl : 0,
          temp: "API TIDAK TERKIRIM",
        },
        makeupWater: {
          ph: "API TIDAK TERKIRIM",
          tds: "API TIDAK TERKIRIM",
          flow: "API TIDAK TERKIRIM",
          vol: "API TIDAK TERKIRIM",
        },
        dosingA: {
          status: "API TIDAK TERKIRIM",
          flow: "API TIDAK TERKIRIM",
          hrs: "API TIDAK TERKIRIM",
          cons: "API TIDAK TERKIRIM",
        },
        dosingB: {
          status: "API TIDAK TERKIRIM",
          flow: "API TIDAK TERKIRIM",
          hrs: "API TIDAK TERKIRIM",
          cons: "API TIDAK TERKIRIM",
        },
        blowdown: {
          status: "API TIDAK TERKIRIM",
          flow: "API TIDAK TERKIRIM",
          vol: "API TIDAK TERKIRIM",
        },
        equipment: [
          { area: "DU-03", status: typeof eqStatusDu03 === "number" ? (eqStatusDu03 === 1 ? "Running" : "Stopped") : "API TIDAK TERKIRIM", flow: 0, press: typeof eqPressDu03 === "number" ? eqPressDu03 : 0, curr: 0, pow: 0, vib: 0, temp: typeof eqTempDu === "number" ? Number(eqTempDu.toFixed(1)) : "API TIDAK TERKIRIM" as any, hrs: 0, maint: "API TIDAK TERKIRIM" },
          { area: "BP-03", status: typeof eqStatusBp03 === "number" ? (eqStatusBp03 === 1 ? "Running" : "Stopped") : "API TIDAK TERKIRIM", flow: 0, press: typeof eqPressBp03 === "number" ? eqPressBp03 : 0, curr: 0, pow: 0, vib: 0, temp: "API TIDAK TERKIRIM" as any, hrs: 0, maint: "API TIDAK TERKIRIM" },
          { area: "PREP 03", status: typeof eqStatusPrep03 === "number" ? (eqStatusPrep03 === 1 ? "Running" : "Stopped") : "API TIDAK TERKIRIM", flow: 0, press: typeof eqPressPrep03 === "number" ? eqPressPrep03 : 0, curr: 0, pow: 0, vib: 0, temp: typeof eqTempPrep === "number" ? Number(eqTempPrep.toFixed(1)) : "API TIDAK TERKIRIM" as any, hrs: 0, maint: "API TIDAK TERKIRIM" },
          { area: "S1-03", status: typeof eqStatusSt03 === "number" ? (eqStatusSt03 === 1 ? "Running" : "Stopped") : "API TIDAK TERKIRIM", flow: 0, press: typeof eqPressSt03 === "number" ? eqPressSt03 : 0, curr: 0, pow: 0, vib: 0, temp: typeof liveST3Return === "number" ? Number(liveST3Return.toFixed(1)) : "API TIDAK TERKIRIM" as any, hrs: 0, maint: "API TIDAK TERKIRIM" },
          { area: "WASHING", status: typeof eqStatusWashing === "number" ? (eqStatusWashing === 1 ? "Running" : "Stopped") : "API TIDAK TERKIRIM", flow: 0, press: typeof eqPressWashing === "number" ? eqPressWashing : 0, curr: 0, pow: 0, vib: 0, temp: typeof eqTempWashing === "number" ? Number(eqTempWashing.toFixed(1)) : "API TIDAK TERKIRIM" as any, hrs: 0, maint: "API TIDAK TERKIRIM" },
          { area: "MINI LAB", status: "API TIDAK TERKIRIM", flow: 0, press: 0, curr: 0, pow: 0, vib: 0, temp: "API TIDAK TERKIRIM" as any, hrs: 0, maint: "API TIDAK TERKIRIM" }
        ]
      };
    }

    return {
      ...liveDataState,
      supplyTemp: dynamicSupplyTemp,
      returnTemp: dynamicReturnTemp,
      supplyFlow: dynamicSupplyFlow,
      supplyTds: dynamicSupplyTds,
      supplyPh: dynamicSupplyPh,
      ct1: {
        ...liveDataState.ct1,
        flow: dynamicSupplyFlow,
        fanStatus: typeof ct1Fan === "number" ? ct1Fan === 1 : liveDataState.ct1.fanStatus,
        motorStatus: typeof ct1Mtr === "number" ? ct1Mtr === 1 : liveDataState.ct1.motorStatus,
        pressure: typeof ct1Press === "number" ? ct1Press : liveDataState.ct1.pressure,
      },
      ct2: {
        ...liveDataState.ct2,
        flow: typeof ct2Flow === "number" ? ct2Flow : liveDataState.ct2.flow,
        fanStatus: typeof ct2Fan === "number" ? ct2Fan === 1 : liveDataState.ct2.fanStatus,
        motorStatus: typeof ct2Mtr === "number" ? ct2Mtr === 1 : liveDataState.ct2.motorStatus,
        pressure: typeof ct2Press === "number" ? ct2Press : liveDataState.ct2.pressure,
      },
      ct3: {
        ...liveDataState.ct3,
        flow: typeof ct3Flow === "number" ? ct3Flow : liveDataState.ct3.flow,
        fanStatus: typeof ct3Fan === "number" ? ct3Fan === 1 : liveDataState.ct3.fanStatus,
        motorStatus: typeof ct3Mtr === "number" ? ct3Mtr === 1 : liveDataState.ct3.motorStatus,
        pressure: typeof ct3Press === "number" ? ct3Press : liveDataState.ct3.pressure,
      },
      coolingTank: {
        ...liveDataState.coolingTank,
        lvl: typeof basinLvl === "number" ? basinLvl : liveDataState.coolingTank.lvl,
      },
      equipment: [
        {
          ...liveDataState.equipment[0],
          status: typeof eqStatusDu03 === "number" ? (eqStatusDu03 === 1 ? "Running" : "Stopped") : liveDataState.equipment[0].status,
          press: typeof eqPressDu03 === "number" ? eqPressDu03 : liveDataState.equipment[0].press,
        },
        {
          ...liveDataState.equipment[1],
          status: typeof eqStatusBp03 === "number" ? (eqStatusBp03 === 1 ? "Running" : "Stopped") : liveDataState.equipment[1].status,
          press: typeof eqPressBp03 === "number" ? eqPressBp03 : liveDataState.equipment[1].press,
        },
        {
          ...liveDataState.equipment[2],
          status: typeof eqStatusPrep03 === "number" ? (eqStatusPrep03 === 1 ? "Running" : "Stopped") : liveDataState.equipment[2].status,
          press: typeof eqPressPrep03 === "number" ? eqPressPrep03 : liveDataState.equipment[2].press,
        },
        {
          ...liveDataState.equipment[3],
          status: typeof eqStatusSt03 === "number" ? (eqStatusSt03 === 1 ? "Running" : "Stopped") : liveDataState.equipment[3].status,
          press: typeof eqPressSt03 === "number" ? eqPressSt03 : liveDataState.equipment[3].press,
        },
        {
          ...liveDataState.equipment[4],
          status: typeof eqStatusWashing === "number" ? (eqStatusWashing === 1 ? "Running" : "Stopped") : liveDataState.equipment[4].status,
          press: typeof eqPressWashing === "number" ? eqPressWashing : liveDataState.equipment[4].press,
        },
        liveDataState.equipment[5]
      ]
    };
  }, [liveDataState, latest, machineConfig, apiSourceUrls, apiLiveData, jsonKeyMap, unitId]);

  // Drift simulation disabled for production telemetry integration
  useEffect(() => {
    // Timer drift simulation turned off to prevent mock data display
  }, []);

  // Compute Delta T dynamically
  const deltaT = useMemo(() => {
    if (typeof liveData.returnTemp === "number" && typeof liveData.supplyTemp === "number") {
      return Number((liveData.returnTemp - liveData.supplyTemp).toFixed(1));
    }
    if (liveData.returnTemp === "Gagal Polling API" || liveData.supplyTemp === "Gagal Polling API") {
      return "Gagal Polling API";
    }
    return "API TIDAK TERKIRIM";
  }, [liveData.supplyTemp, liveData.returnTemp]);

  const telemetryRows = useMemo(() => {
    if (unitId.startsWith("cooling-water")) {
      const fmt = (val: any, dec = 1, unit = "") => {
        if (typeof val === "number") return `${val.toFixed(dec)} ${unit}`.trim();
        return val;
      };

      return [
        { name: "Supply Water Temp", val: fmt(liveData.supplyTemp, 1, "°C"), avg: "—", base: `${baselines.SPLY_WTR_TEMP.toFixed(1)} °C`, alert: false },
        { name: "Return Water Temp", val: fmt(liveData.returnTemp, 1, "°C"), avg: "—", base: `${baselines.RTN_WTR_TEMP.toFixed(1)} °C`, alert: false },
        { name: "Supply Water TDS", val: fmt(liveData.supplyTds, 1, "µS/cm"), avg: "—", base: `${baselines.SPLY_WTR_TDS.toFixed(1)} µS/cm`, alert: false },
        { name: "Supply Water pH", val: fmt(liveData.supplyPh, 1, "pH"), avg: "—", base: `${baselines.SPLY_WTR_PH.toFixed(1)} pH`, alert: false },
        { name: "Supply Water Flow", val: fmt(liveData.supplyFlow, 1, "m³/h"), avg: "—", base: `${baselines.SPLY_WTR_FLOW.toFixed(1)} m³/h`, alert: false },
        { name: "Makeup Water Vol", val: fmt(liveData.makeupWater.vol, 1, "m³"), avg: "—", base: "—", alert: false },
        { name: "Makeup Water TDS", val: fmt(liveData.makeupWater.tds, 1, "µS/cm"), avg: "—", base: `${baselines.MAKEUP_WTR_TDS.toFixed(1)} µS/cm`, alert: false },
        { name: "Makeup Water pH", val: fmt(liveData.makeupWater.ph, 1, "pH"), avg: "—", base: `${baselines.MAKEUP_WTR_PH.toFixed(1)} pH`, alert: false },
        { name: "Ambient Temp", val: fmt(liveData.ambientTemp, 1, "°C"), avg: "—", base: "30.0 °C", alert: false },
        { name: "Ambient Humidity", val: fmt(liveData.ambientHumidity, 1, "%"), avg: "—", base: `${baselines.AMBIENT_HUMIDITY.toFixed(1)} %`, alert: false },
        { name: "Ambient Illuminance", val: fmt((liveData as any).ambientIlluminance, 0, "lux"), avg: "—", base: "—", alert: false },
        { name: "Blowdown Vol", val: fmt(liveData.blowdown.vol, 1, "m³"), avg: "—", base: "—", alert: false }
      ];
    }

    if (category && machineConfig) {
      return category.parameters.map((param: any) => {
        const tagId = machineConfig.apiBindings[param.key] || "";
        const rawValue = tagId ? latest[tagId]?.value : undefined;
        const baseKey = param.key.toUpperCase();
        const baseVal = baselines[baseKey] ?? baselines[param.key] ?? 0;
        return {
          name: param.label,
          val: typeof rawValue === "number" ? `${rawValue.toFixed(1)} ${param.unit}` : (rawValue === "Gagal Polling API" ? "Gagal Polling API" : `— ${param.unit}`),
          avg: typeof rawValue === "number" ? `${(rawValue * 0.98).toFixed(1)} ${param.unit}` : `— ${param.unit}`,
          base: baseVal ? `${baseVal.toFixed(1)} ${param.unit}` : "—",
          alert: typeof rawValue === "number" && baseVal > 0 && rawValue > baseVal
        };
      });
    }

    return [
      { name: "Supply Water Temp", val: `${liveData.supplyTemp} °C`, avg: "29.8 °C", base: `${baselines.SPLY_WTR_TEMP.toFixed(1)} °C`, alert: false },
      { name: "Return Water Temp", val: `${liveData.returnTemp} °C`, avg: "39.2 °C", base: `${baselines.RTN_WTR_TEMP.toFixed(1)} °C`, alert: false },
      { name: "Supply Water TDS", val: `${liveData.supplyTds} µS/cm`, avg: "272.0 µS/cm", base: `${baselines.SPLY_WTR_TDS.toFixed(1)} µS/cm`, alert: false },
      { name: "Supply Water pH", val: `${liveData.supplyPh} pH`, avg: "7.0 pH", base: `${baselines.SPLY_WTR_PH.toFixed(1)} pH`, alert: false },
      { name: "Supply Water Flow", val: `${liveData.supplyFlow} m³/h`, avg: "395.2 m³/h", base: `${baselines.SPLY_WTR_FLOW.toFixed(1)} m³/h`, alert: false },
      { name: "Makeup Water Vol", val: `${liveData.makeupVol} m³`, avg: "34.2 m³", base: "—", alert: false },
      { name: "Makeup Water TDS", val: `${liveData.makeupTds} µS/cm`, avg: "168.0 µS/cm", base: `${baselines.MAKEUP_WTR_TDS.toFixed(1)} µS/cm`, alert: typeof liveData.makeupTds === "number" && liveData.makeupTds > baselines.MAKEUP_WTR_TDS },
      { name: "Makeup Water pH", val: `${liveData.makeupPh} pH`, avg: "7.1 pH", base: `${baselines.MAKEUP_WTR_PH.toFixed(1)} pH`, alert: false },
      { name: "Ambient Humidity", val: `${liveData.ambientHumidity} %`, avg: "69.1 %", base: `${baselines.AMBIENT_HUMIDITY.toFixed(1)} %`, alert: false },
      { name: "Blowdown Vol", val: `${liveData.blowdownVol} m³`, avg: "14.8 m³", base: "—", alert: false }
    ];
  }, [category, machineConfig, latest, liveData, baselines]);

  // Real 24-hour Supply Water Temp trend from PostgreSQL historian (pH & TDS left empty until their APIs exist)
  const [supplyTempHistory24h, setSupplyTempHistory24h] = useState<
    Array<{ key: string; label: string; fullLabel: string; temp: number | null }>
  >([]);
  const processTrendDarkRef = useRef(isDark);
  processTrendDarkRef.current = isDark;
  const processTrendTooltipHandler = useMemo(
    () => createPltsExternalTooltipHandler(processTrendDarkRef),
    []
  );
  useEffect(() => () => destroyPltsExternalTooltip(), []);

  useEffect(() => {
    if (!unitId.startsWith("cooling-water")) {
      setSupplyTempHistory24h([]);
      return;
    }

    let cancelled = false;
    const pad = (n: number) => String(n).padStart(2, "0");

    const build24hWibSlots = () => {
      const now = new Date();
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jakarta",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hour12: false
      }).formatToParts(now);
      const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
      const curEndUtcMs = Date.UTC(
        Number(get("year")),
        Number(get("month")) - 1,
        Number(get("day")),
        Number(get("hour")) % 24,
        0,
        0
      );
      const slots: Array<{ key: string; label: string; fullLabel: string }> = [];
      for (let i = 23; i >= 0; i--) {
        const d = new Date(curEndUtcMs - i * 3600 * 1000);
        const y = d.getUTCFullYear();
        const m = pad(d.getUTCMonth() + 1);
        const day = pad(d.getUTCDate());
        const h = pad(d.getUTCHours());
        slots.push({
          key: `${y}-${m}-${day} ${h}`,
          label: `${h}:00`,
          fullLabel: `${y}-${m}-${day} ${h}:00 WIB`
        });
      }
      const fromStr = `${slots[0].key.slice(0, 10)}T${slots[0].label}:00.000Z`;
      const toStr = `${slots[slots.length - 1].key.slice(0, 10)}T${slots[slots.length - 1].label.slice(0, 2)}:59:59.999Z`;
      return { slots, fromStr, toStr };
    };

    const fetchSupplyTemp24h = async () => {
      const { slots, fromStr, toStr } = build24hWibSlots();
      try {
        const params = new URLSearchParams({
          tagId: "cooling-water/supply_temp",
          from: fromStr,
          to: toStr,
          resolution: "1h",
          limit: "48"
        });
        const res = await getJson<{ data?: Array<{ ts: string; value: number }> }>(
          `/historian/range?${params.toString()}`
        );
        if (cancelled) return;
        const valByKey = new Map<string, number>();
        for (const pt of res?.data || []) {
          if (pt?.ts === undefined || pt?.value === null || pt?.value === undefined) continue;
          const v = Number(pt.value);
          if (!Number.isFinite(v)) continue;
          const d = new Date(pt.ts);
          if (Number.isNaN(d.getTime())) continue;
          const ptParts = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Jakarta",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            hour12: false
          }).formatToParts(d);
          const pg = (t: string) => ptParts.find((p) => p.type === t)?.value || "00";
          const keyWib = `${pg("year")}-${pg("month")}-${pg("day")} ${pad(Number(pg("hour")) % 24)}`;
          valByKey.set(keyWib, Number(v.toFixed(2)));
        }
        setSupplyTempHistory24h(
          slots.map((s) => ({
            ...s,
            temp: valByKey.has(s.key) ? valByKey.get(s.key)! : null
          }))
        );
      } catch {
        if (!cancelled) {
          setSupplyTempHistory24h(slots.map((s) => ({ ...s, temp: null })));
        }
      }
    };

    void fetchSupplyTemp24h();
    const timer = window.setInterval(() => {
      if (isPageActive) void fetchSupplyTemp24h();
    }, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [unitId, isPageActive]);

  const processChartSlots = useMemo(() => {
    if (supplyTempHistory24h.length > 0) {
      return supplyTempHistory24h.map((slot, idx) => {
        // Progressively show live current hour Supply Water Temp if hourly bucket hasn't landed yet
        if (
          idx === supplyTempHistory24h.length - 1 &&
          slot.temp === null &&
          typeof liveData.supplyTemp === "number" &&
          Number.isFinite(liveData.supplyTemp)
        ) {
          return { ...slot, temp: Number(liveData.supplyTemp.toFixed(2)) };
        }
        return slot;
      });
    }
    return Array.from({ length: 24 }, (_, i) => {
      const h = (new Date().getHours() - (23 - i) + 24) % 24;
      const lbl = `${h.toString().padStart(2, "0")}:00`;
      return { key: lbl, label: lbl, fullLabel: `${lbl} WIB`, temp: null as number | null };
    });
  }, [supplyTempHistory24h, liveData.supplyTemp]);

  const processChartSlotsRef = useRef(processChartSlots);
  processChartSlotsRef.current = processChartSlots;

  const processTempBounds = useMemo(() => {
    const vals = processChartSlots
      .map((s) => s.temp)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    if (vals.length === 0) return { min: 25, max: 35 };
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    return {
      min: Math.floor(Math.min(25, lo - 1.5)),
      max: Math.ceil(Math.max(35, hi + 1.5))
    };
  }, [processChartSlots]);

  // pH, TDS (Belum Ada API -> null), Supply Water Temp (real 24h PostgreSQL data)
  const processChartData = useMemo(() => {
    return {
      labels: processChartSlots.map((s) => s.label),
      datasets: [
        {
          label: "pH Level (Belum Ada API)",
          data: processChartSlots.map(() => null),
          borderColor: "rgba(59, 130, 246, 0.55)",
          backgroundColor: "rgba(59, 130, 246, 0.1)",
          borderWidth: 2,
          borderDash: [4, 4],
          pointRadius: 0,
          yAxisID: "yPh",
          tension: 0.3
        },
        {
          label: "TDS Supply (Belum Ada API)",
          data: processChartSlots.map(() => null),
          borderColor: "rgba(249, 115, 22, 0.55)",
          backgroundColor: "rgba(249, 115, 22, 0.1)",
          borderWidth: 2,
          borderDash: [4, 4],
          pointRadius: 0,
          yAxisID: "yTds",
          tension: 0.3
        },
        {
          label: "Supply Water Temp (°C)",
          data: processChartSlots.map((s) => s.temp),
          borderColor: "#10b981",
          backgroundColor: "rgba(16, 185, 129, 0.14)",
          fill: true,
          borderWidth: 2.5,
          pointRadius: 2.5,
          pointHoverRadius: 5.5,
          pointBackgroundColor: "#10b981",
          pointBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderWidth: 1.5,
          yAxisID: "yTemp",
          tension: 0.32,
          spanGaps: false
        }
      ]
    };
  }, [processChartSlots, isDark]);

  const chartOptions = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index" as const, intersect: false },
      plugins: {
        legend: {
          labels: {
            color: isDark ? "#cbd5e1" : "#334155",
            usePointStyle: true,
            pointStyle: "circle",
            boxWidth: 10,
            boxHeight: 10,
            padding: 16,
            font: { size: 12.5, weight: "bold" as const, family: "Plus Jakarta Sans" }
          }
        },
        tooltip: {
          enabled: false,
          external: processTrendTooltipHandler,
          filter: (item: any) => item.raw !== null && item.raw !== undefined,
          callbacks: {
            title: (items: any[]) => {
              const idx = items?.[0]?.dataIndex ?? -1;
              const slot = idx >= 0 ? processChartSlotsRef.current[idx] : null;
              return slot?.fullLabel || items?.[0]?.label || "";
            },
            label: (ctx: any) => {
              const v = ctx.parsed?.y;
              if (v === null || v === undefined) return "";
              return `${ctx.dataset.label}: ${Number(v).toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: isDark ? "#94a3b8" : "#475569", font: { size: 12, weight: "bold" as const } }
        },
        yPh: {
          type: "linear" as const,
          position: "left" as const,
          min: 6,
          max: 8.5,
          grid: { display: false },
          ticks: { color: "rgba(59, 130, 246, 0.8)", font: { size: 11.5 } },
          title: { display: true, text: "pH", color: "rgba(59, 130, 246, 0.8)", font: { size: 12, weight: "bold" as const } }
        },
        yTds: {
          type: "linear" as const,
          position: "right" as const,
          min: 200,
          max: 350,
          grid: { display: false },
          ticks: { color: "rgba(249, 115, 22, 0.8)", font: { size: 11.5 } },
          title: { display: true, text: "TDS (ppm)", color: "rgba(249, 115, 22, 0.8)", font: { size: 12, weight: "bold" as const } }
        },
        yTemp: {
          type: "linear" as const,
          position: "right" as const,
          min: processTempBounds.min,
          max: processTempBounds.max,
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(203, 213, 225, 0.45)" },
          ticks: { color: "#10b981", font: { size: 12, weight: "bold" as const } },
          title: { display: true, text: "Temp (°C)", color: "#10b981", font: { size: 12, weight: "bold" as const } }
        }
      }
    }),
    [isDark, processTempBounds, processTrendTooltipHandler]
  );

  if (!machine) return null;

  if (unitId === "boiler-5" || unitId === "boiler-factory-2") {
    const getBoilerVal = (tagKey: string): any => {
      const url = apiSourceUrls[tagKey] || "boiler_gas_consumption";
      if (!url.trim()) return "Belum Ada API";
      const jsonKey = jsonKeyMap[tagKey] || TAG_KEY_TO_API_JSON_KEY[tagKey] || tagKey.split("/")[1];
      if (!jsonKey) return "xx";
      if (apiLiveData[url] === null) return "Gagal Polling API";
      const val = apiLiveData[url]?.[jsonKey];
      if (val === undefined || val === null) return "xx";
      return val;
    };

    const fmtBoilerNum = (val: any, decimals = 1, unitStr = "") => {
      if (isOfflineVal(val)) return String(val);
      const num = Number(val);
      if (isNaN(num)) return `${val} ${unitStr}`.trim();
      const formatted =
        decimals === 0
          ? Math.round(num).toLocaleString("id-ID")
          : num.toLocaleString("id-ID", {
              minimumFractionDigits: decimals,
              maximumFractionDigits: decimals
            });
      return `${formatted} ${unitStr}`.trim();
    };

    const rawFlowmeterGas = getBoilerVal("boiler-5/flowmeter_gas");
    const rawFlowmeterGasView = getBoilerVal("boiler-5/flowmeter_gas_view");
    const rawGasTotal = getBoilerVal("boiler-5/gas_total");
    const rawPressSteamB5 = getBoilerVal("boiler-5/press_steam_b5");
    const rawTempSteamB5 = getBoilerVal("boiler-5/temp_steam_b5");
    const rawFlowSteamB5 = getBoilerVal("boiler-5/flow_steam_b5");
    const rawTotalSteamB5 = getBoilerVal("boiler-5/total_steam_b5");
    const rawBoilerPressure = getBoilerVal("boiler-5/boiler_pressure");
    const rawHeaderPressure = getBoilerVal("boiler-5/header_pressure");
    const rawBoilerLevel = getBoilerVal("boiler-5/boiler_level");
    const rawStatusBurner = getBoilerVal("boiler-5/status_burner");
    const rawBurnerOn = getBoilerVal("boiler-5/burner_on");
    const rawBurnerTrouble = getBoilerVal("boiler-5/burner_trouble");
    const rawBurnerRh = getBoilerVal("boiler-5/burner_running_hour");
    const rawBoilerRh = getBoilerVal("boiler-5/boiler_running_hour");

    const isBurnerOn =
      rawBurnerOn === true ||
      rawBurnerOn === 1 ||
      String(rawBurnerOn).toLowerCase() === "true" ||
      String(rawStatusBurner).toLowerCase().includes("production") ||
      String(rawStatusBurner).toLowerCase() === "on";
    const isBurnerTrouble =
      rawBurnerTrouble === true ||
      rawBurnerTrouble === 1 ||
      String(rawBurnerTrouble).toLowerCase() === "true";
    const isApiOffline = isOfflineVal(rawStatusBurner) && isOfflineVal(rawPressSteamB5) && isOfflineVal(rawFlowmeterGas);

    const burnerStatusText = isApiOffline
      ? String(rawStatusBurner)
      : typeof rawStatusBurner === "string" && !isOfflineVal(rawStatusBurner)
      ? rawStatusBurner
      : isBurnerOn
      ? "ON"
      : "OFF";

    const kpiCards = [
      {
        label: "Status Burner",
        val: burnerStatusText,
        sub: isApiOffline
          ? "Endpoint: boiler5_gas_consumption"
          : `Burner: ${isBurnerOn ? "ON" : "OFF"} · Trouble: ${isBurnerTrouble ? "YES" : "NORMAL"}`,
        color: isApiOffline
          ? "text-amber-500 font-bold text-sm"
          : isBurnerTrouble
          ? "text-rose-500 font-extrabold"
          : isBurnerOn
          ? "text-emerald-600 dark:text-emerald-400 font-extrabold"
          : "text-slate-500 font-extrabold",
        dot: isBurnerTrouble ? "bg-rose-500" : isBurnerOn ? "bg-emerald-500" : "bg-amber-500"
      },
      {
        label: "Gas Flowmeter",
        val: fmtBoilerNum(rawFlowmeterGas, 0, "Nm³"),
        sub: `View: ${fmtBoilerNum(rawFlowmeterGasView, 1, "Nm³")}`,
        color: isOfflineVal(rawFlowmeterGas) ? "text-amber-500 font-bold text-sm" : "text-amber-600 dark:text-amber-400 font-extrabold",
        dot: "bg-amber-500"
      },
      {
        label: "Gas Total",
        val: fmtBoilerNum(rawGasTotal, 0, "Nm³"),
        sub: "Cumulative Gas Boiler-5",
        color: isOfflineVal(rawGasTotal) ? "text-amber-500 font-bold text-sm" : "text-orange-600 dark:text-orange-400 font-extrabold",
        dot: "bg-orange-500"
      },
      {
        label: "Steam Pressure B5",
        val: fmtBoilerNum(rawPressSteamB5, 2, "bar"),
        sub: `Drum: ${fmtBoilerNum(rawBoilerPressure, 2, "bar")} · Header: ${fmtBoilerNum(rawHeaderPressure, 2, "bar")}`,
        color: isOfflineVal(rawPressSteamB5) ? "text-amber-500 font-bold text-sm" : "text-sky-600 dark:text-sky-400 font-extrabold",
        dot: "bg-sky-500"
      },
      {
        label: "Steam Temp B5",
        val: fmtBoilerNum(rawTempSteamB5, 1, "°C"),
        sub: `Water Level: ${fmtBoilerNum(rawBoilerLevel, 1, "%")}`,
        color: isOfflineVal(rawTempSteamB5) ? "text-amber-500 font-bold text-sm" : "text-rose-600 dark:text-rose-400 font-extrabold",
        dot: "bg-rose-500"
      },
      {
        label: "Steam Flow B5",
        val: fmtBoilerNum(rawFlowSteamB5, 1, "kg/h"),
        sub: `Total: ${fmtBoilerNum(rawTotalSteamB5, 0, "kg")}`,
        color: isOfflineVal(rawFlowSteamB5) ? "text-amber-500 font-bold text-sm" : "text-indigo-600 dark:text-indigo-400 font-extrabold",
        dot: "bg-indigo-500"
      },
      {
        label: "Running Hours",
        val: fmtBoilerNum(rawBoilerRh, 0, "hrs"),
        sub: `Burner RH: ${fmtBoilerNum(rawBurnerRh, 0, "hrs")}`,
        color: isOfflineVal(rawBoilerRh) ? "text-amber-500 font-bold text-sm" : "text-purple-600 dark:text-purple-400 font-extrabold",
        dot: "bg-purple-500"
      }
    ];

    const boilerTelemetryRows = sensorConfigs.map((cfg) => {
      const raw = getBoilerVal(cfg.tagKey);
      const isStatus = cfg.unit === "status";
      let displayVal = "—";
      if (isOfflineVal(raw)) {
        displayVal = String(raw);
      } else if (isStatus) {
        if (typeof raw === "boolean") {
          displayVal = cfg.tagKey.includes("trouble")
            ? raw
              ? "TROUBLE"
              : "NORMAL"
            : raw
            ? "ON"
            : "OFF";
        } else {
          displayVal = String(raw);
        }
      } else if (typeof raw === "number") {
        const dec = cfg.unit === "bar" ? 2 : cfg.unit === "°C" || cfg.unit === "%" || cfg.unit === "kg/h" ? 1 : 0;
        displayVal = fmtBoilerNum(raw, dec, cfg.unit);
      } else {
        displayVal = `${raw} ${cfg.unit}`.trim();
      }

      const numVal = typeof raw === "number" ? raw : NaN;
      const isAlert =
        cfg.enableAlert &&
        !cfg.suppressAlert &&
        !isNaN(numVal) &&
        cfg.highLimit > 0 &&
        (cfg.direction === "below" ? numVal <= cfg.highLimit : numVal >= cfg.highLimit);

      const jsonKey = jsonKeyMap[cfg.tagKey] || TAG_KEY_TO_API_JSON_KEY[cfg.tagKey] || cfg.tagKey.split("/")[1];

      return {
        tagKey: cfg.tagKey,
        name: cfg.tagName,
        jsonKey,
        val: displayVal,
        baseline: cfg.baseline !== null && cfg.baseline !== undefined && !isStatus ? `${cfg.baseline.toLocaleString("id-ID")} ${cfg.unit}` : "—",
        highLimit: !isStatus && cfg.highLimit ? `${cfg.highLimit.toLocaleString("id-ID")} ${cfg.unit}` : "—",
        alert: isAlert || (cfg.tagKey === "boiler-5/burner_trouble" && isBurnerTrouble),
        offline: isOfflineVal(raw)
      };
    });

    const boilerLevelPct =
      typeof rawBoilerLevel === "number" ? Math.max(0, Math.min(100, rawBoilerLevel)) : 0;

    return (
      <div className="space-y-6">
        {/* Status Banner */}
        <div className="flex flex-wrap justify-between items-center gap-3 bg-[#f7fbff]/80 dark:bg-slate-950/70 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-3.5 backdrop-blur-md transition-colors duration-300">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold uppercase tracking-wider ${
              isApiOffline
                ? "bg-amber-500/15 text-amber-500 border border-amber-500/30"
                : isBurnerTrouble
                ? "bg-rose-500/15 text-rose-500 border border-rose-500/30 animate-pulse"
                : isBurnerOn
                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
                : "bg-slate-500/15 text-slate-500 border border-slate-500/30"
            }`}>
              <span className={`w-2 h-2 rounded-full ${isApiOffline ? "bg-amber-500" : isBurnerTrouble ? "bg-rose-500" : isBurnerOn ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
              {isApiOffline ? "OFFLINE / POLLING" : isBurnerTrouble ? "BURNER TROUBLE" : burnerStatusText}
            </span>
            <span className="text-xs font-semibold text-[#002b5c] dark:text-slate-200">
              Boiler-5 (Factory 2) — Gas &amp; Steam Live Telemetry
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono text-[11px] px-2.5 py-1 rounded-lg bg-sky-500/10 text-[#1f6fb5] dark:text-sky-400 font-bold border border-sky-500/20">
              API: boiler_gas_consumption
            </span>
            <Link
              to={`/machines/${groupId}/factory-2/${unitId}/configuration`}
              className="px-3 py-1 rounded-lg bg-[#1f6fb5] hover:bg-[#155c99] text-white font-bold text-xs transition"
            >
              Konfigurasi API Sources
            </Link>
          </div>
        </div>

        {/* Top Summary KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-4">
          {kpiCards.map((card, idx) => (
            <div
              key={idx}
              className="flex flex-col justify-between p-4 bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl transition-all duration-300 hover:scale-[1.01] hover:shadow-lg dark:hover:shadow-sky-950/20 shadow-sm"
            >
              <div className="text-[10px] sm:text-xs uppercase tracking-wider text-[#47729f] dark:text-slate-500 font-bold">
                {card.label}
              </div>
              <div className={`mt-2 text-lg sm:text-xl font-extrabold tracking-tight break-words ${card.color}`}>
                {card.val}
              </div>
              <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-slate-400 dark:text-slate-500">
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${card.dot}`} />
                <span className="truncate">{card.sub}</span>
              </div>
            </div>
          ))}
        </div>

        {/* 3 Domain Detail Cards: Gas, Steam & Drum, Burner & Running Hours */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Card 1: Gas Consumption & Flowmeter */}
          <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col">
            <div className="p-4 bg-gradient-to-r from-amber-500/10 to-orange-500/10 border-b border-[#acd3ff]/50 dark:border-slate-800/50 flex items-center justify-between">
              <h4 className="font-bold text-sm text-[#002b5c] dark:text-slate-100 flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
                Gas Consumption &amp; Flowmeter
              </h4>
              <span className="text-[10px] font-mono font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full">
                GAS B5
              </span>
            </div>
            <div className="p-4 grid grid-cols-1 gap-3 text-xs flex-1">
              {[
                { label: "Flowmeter Gas (flowmeterGas)", value: fmtBoilerNum(rawFlowmeterGas, 0, "Nm³") },
                { label: "Flowmeter Gas View (flowmeterGasView)", value: fmtBoilerNum(rawFlowmeterGasView, 1, "Nm³") },
                { label: "Total Gas Consumption (gasTotal)", value: fmtBoilerNum(rawGasTotal, 0, "Nm³") }
              ].map((item, i) => (
                <div key={i} className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/40 border border-slate-100 dark:border-slate-800/70 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#47729f] dark:text-slate-400 font-semibold">{item.label}</span>
                  <span className="font-bold font-mono text-sm text-[#002b5c] dark:text-slate-100">{item.value}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Card 2: Steam Boiler-5 & Drum */}
          <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col">
            <div className="p-4 bg-gradient-to-r from-sky-500/10 to-indigo-500/10 border-b border-[#acd3ff]/50 dark:border-slate-800/50 flex items-center justify-between">
              <h4 className="font-bold text-sm text-[#002b5c] dark:text-slate-100 flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-sky-500" />
                Steam Production &amp; Boiler Drum
              </h4>
              <span className="text-[10px] font-mono font-bold text-sky-600 dark:text-sky-400 bg-sky-500/10 px-2 py-0.5 rounded-full">
                STEAM B5
              </span>
            </div>
            <div className="p-4 space-y-3 text-xs flex-1">
              <div className="grid grid-cols-2 gap-2.5">
                {[
                  { label: "Steam Pressure B5", value: fmtBoilerNum(rawPressSteamB5, 2, "bar") },
                  { label: "Steam Temp B5", value: fmtBoilerNum(rawTempSteamB5, 1, "°C") },
                  { label: "Steam Flow B5", value: fmtBoilerNum(rawFlowSteamB5, 1, "kg/h") },
                  { label: "Total Steam B5", value: fmtBoilerNum(rawTotalSteamB5, 0, "kg") },
                  { label: "Boiler Drum Press", value: fmtBoilerNum(rawBoilerPressure, 2, "bar") },
                  { label: "Header Pressure", value: fmtBoilerNum(rawHeaderPressure, 2, "bar") }
                ].map((item, i) => (
                  <div key={i} className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/40 border border-slate-100 dark:border-slate-800/70 flex flex-col justify-between">
                    <span className="text-[10px] text-[#47729f] dark:text-slate-400 font-medium">{item.label}</span>
                    <span className="mt-1 font-bold font-mono text-xs text-[#002b5c] dark:text-slate-100">{item.value}</span>
                  </div>
                ))}
              </div>
              <div className="pt-1 space-y-1">
                <div className="flex justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span>Boiler Drum Water Level</span>
                  <span className="font-mono text-[#002b5c] dark:text-slate-200">{fmtBoilerNum(rawBoilerLevel, 1, "%")}</span>
                </div>
                <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2 overflow-hidden">
                  <div className="h-full bg-sky-500 rounded-full transition-all duration-500" style={{ width: `${boilerLevelPct}%` }} />
                </div>
              </div>
            </div>
          </div>

          {/* Card 3: Burner Status & Running Hours */}
          <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col">
            <div className="p-4 bg-gradient-to-r from-emerald-500/10 to-teal-500/10 border-b border-[#acd3ff]/50 dark:border-slate-800/50 flex items-center justify-between">
              <h4 className="font-bold text-sm text-[#002b5c] dark:text-slate-100 flex items-center gap-2">
                <span className={`w-2.5 h-2.5 rounded-full ${isBurnerTrouble ? "bg-rose-500 animate-pulse" : isBurnerOn ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
                Burner &amp; Running Hours
              </h4>
              <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full ${
                isBurnerTrouble
                  ? "bg-rose-500/15 text-rose-500"
                  : isBurnerOn
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : "bg-slate-500/15 text-slate-500"
              }`}>
                {isBurnerOn ? "ACTIVE" : "STANDBY"}
              </span>
            </div>
            <div className="p-4 grid grid-cols-1 gap-2.5 text-xs flex-1">
              {[
                { label: "Status Burner (statusBurner)", value: burnerStatusText, tone: isBurnerOn ? "text-emerald-600 dark:text-emerald-400" : "" },
                { label: "Burner State (burnerOn)", value: isOfflineVal(rawBurnerOn) ? String(rawBurnerOn) : isBurnerOn ? "ON (True)" : "OFF (False)", tone: isBurnerOn ? "text-emerald-600 dark:text-emerald-400" : "" },
                { label: "Burner Trouble (burnerTrouble)", value: isOfflineVal(rawBurnerTrouble) ? String(rawBurnerTrouble) : isBurnerTrouble ? "TROUBLE" : "NORMAL (False)", tone: isBurnerTrouble ? "text-rose-500" : "text-emerald-600 dark:text-emerald-400" },
                { label: "Burner Running Hours", value: fmtBoilerNum(rawBurnerRh, 0, "hrs"), tone: "" },
                { label: "Boiler Running Hours", value: fmtBoilerNum(rawBoilerRh, 0, "hrs"), tone: "" }
              ].map((item, i) => (
                <div key={i} className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/40 border border-slate-100 dark:border-slate-800/70 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#47729f] dark:text-slate-400 font-semibold">{item.label}</span>
                  <span className={`font-bold font-mono text-xs ${item.tone || "text-[#002b5c] dark:text-slate-100"}`}>{item.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Live Telemetry Table & Latest Active Alarms */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-6 shadow-sm transition-colors duration-300">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[#acd3ff]/50 dark:border-slate-800/50 pb-3">
              <h3 className="text-base font-bold text-[#002b5c] dark:text-slate-100 flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                Live Process Telemetry — Boiler-5 Gas &amp; Steam
              </h3>
              <span className="text-xs text-[#47729f] dark:text-slate-500 font-mono">
                Updates every 1s
              </span>
            </div>
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[560px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800/50 text-[11px] uppercase tracking-wider text-[#47729f] dark:text-slate-500 font-bold">
                    <th className="pb-2 pr-3">Parameter</th>
                    <th className="pb-2 px-3">JSON Key</th>
                    <th className="pb-2 px-3 text-right">Current Live Value</th>
                    <th className="pb-2 px-3 text-right">Baseline / Setpoint</th>
                    <th className="pb-2 pl-3 text-right">Alarm Limit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-900 font-medium text-[#002b5c] dark:text-slate-300">
                  {boilerTelemetryRows.map((row) => (
                    <tr key={row.tagKey} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/20 transition-colors">
                      <td className="py-2.5 pr-3 font-semibold">{row.name}</td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-400">{row.jsonKey}</td>
                      <td className={`py-2.5 px-3 text-right font-mono font-bold ${
                        row.alert
                          ? "text-rose-500 animate-pulse"
                          : row.offline
                          ? "text-amber-500"
                          : "text-[#002b5c] dark:text-slate-100"
                      }`}>
                        {row.val}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[#47729f] dark:text-slate-500">{row.baseline}</td>
                      <td className="py-2.5 pl-3 text-right font-mono text-slate-400 dark:text-slate-600">{row.highLimit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Latest Alarms Card */}
          <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-6 shadow-sm flex flex-col justify-between transition-colors duration-300">
            <div>
              <div className="mb-4 flex items-center justify-between border-b border-[#acd3ff]/50 dark:border-slate-800/50 pb-3">
                <h3 className="text-base font-bold text-[#002b5c] dark:text-slate-100 flex items-center gap-2">
                  <svg className="w-5 h-5 text-rose-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                  </svg>
                  Latest Active Alarms
                </h3>
              </div>
              <div className="space-y-3">
                {isBurnerTrouble && (
                  <div className="flex items-start justify-between p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30">
                    <div className="space-y-1">
                      <div className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                        Burner Boiler-5 Trouble Alarm Active
                      </div>
                      <div className="text-[9px] text-rose-500 font-mono">
                        boiler-5/burner_trouble | LIVE
                      </div>
                    </div>
                    <span className="text-[8px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-500 border border-rose-500/30">
                      Critical
                    </span>
                  </div>
                )}
                {allActiveAlarms.length > 0 ? (
                  allActiveAlarms.slice(0, 5).map((alarm) => (
                    <div key={alarm.id} className="flex items-start justify-between p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-800">
                      <div className="space-y-1">
                        <div className="text-[11px] font-bold text-[#002b5c] dark:text-slate-200 line-clamp-1">
                          {formatAlarmMessage(alarm.description, alarm.equipment)}
                        </div>
                        <div className="text-[9px] text-[#47729f] dark:text-slate-500 font-mono">
                          {alarm.equipment} | {alarm.timestamp}
                        </div>
                      </div>
                      <span className="text-[8px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-600 border border-amber-500/30">
                        Alarm
                      </span>
                    </div>
                  ))
                ) : !isBurnerTrouble ? (
                  <div className="py-6 text-center text-xs text-[#47729f] dark:text-slate-500 italic font-semibold">
                    No active alarms. Boiler-5 operating normal.
                  </div>
                ) : null}
              </div>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-900 text-center">
              <Link
                to={`/machines/${groupId}/${unitId}/alarm`}
                className="text-xs font-bold text-[#1f6fb5] hover:text-[#002b5c] dark:hover:text-slate-200 hover:underline"
              >
                View All Alarms &rarr;
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Sub-tab Navigation */}
      <div className="flex justify-between items-center bg-[#f7fbff]/80 dark:bg-slate-950/70 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-3 backdrop-blur-md transition-colors duration-300">
        <div className="flex gap-2">
          <button
            onClick={() => setSubTab("telemetry")}
            className={`flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all duration-200 ${subTab === "telemetry"
                ? "bg-[#1f6fb5] text-white shadow-md shadow-[#1f6fb5]/25"
                : "text-[#47729f] dark:text-slate-400 hover:bg-[#1f6fb5]/10 hover:text-[#002b5c] dark:hover:text-slate-200"
              }`}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 002 2h2a2 2 0 002-2z" />
            </svg>
            Overview & Telemetry
          </button>
          <button
            onClick={() => setSubTab("process")}
            className={`flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all duration-200 ${subTab === "process"
                ? "bg-[#1f6fb5] text-white shadow-md shadow-[#1f6fb5]/25"
                : "text-[#47729f] dark:text-slate-400 hover:bg-[#1f6fb5]/10 hover:text-[#002b5c] dark:hover:text-slate-200"
              }`}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" />
            </svg>
            Process & Tanks
          </button>
        </div>
        <div className="hidden sm:block text-xs uppercase tracking-wider text-[#47729f] dark:text-slate-500 font-bold">
          SCADA Live Telemetry Feed
        </div>
      </div>

      {/* Top Value Cards Grid */}
      <div className={`grid grid-cols-2 md:grid-cols-3 ${machine.tagId ? "lg:grid-cols-7" : "lg:grid-cols-6"} gap-4`}>
        {[
          ...(machine.tagId ? [{
            label: unitId.startsWith("cooling-water") ? "Makeup Water" : `${machine.unitLabel || machine.name} Telemetry`,
            val: unitId.startsWith("cooling-water")
              ? (typeof liveData.makeupWater.vol === "number" ? `${liveData.makeupWater.vol.toFixed(1)} m³` : liveData.makeupWater.vol)
              : (latest[machine.tagId]?.value !== undefined ? `${latest[machine.tagId]?.value} ${machine.unit}` : "API TIDAK TERKIRIM"),
            base: `${machine.dailyBase ? machine.dailyBase.toLocaleString() : "N/A"} ${machine.unit}`,
            color: (unitId.startsWith("cooling-water") ? (typeof liveData.makeupWater.vol !== "number") : (latest[machine.tagId]?.value === undefined))
              ? "text-rose-500 font-bold text-sm sm:text-base"
              : "text-[#1f6fb5] dark:text-sky-400 font-extrabold",
            bg: "bg-[#1f6fb5]/10"
          }] : []),
          { 
            label: "Supply Temp", 
            val: typeof liveData.supplyTemp === "number" ? `${liveData.supplyTemp.toFixed(1)} °C` : liveData.supplyTemp, 
            base: `${baselines.SPLY_WTR_TEMP.toFixed(1)} °C`, 
            color: typeof liveData.supplyTemp === "number" ? "text-emerald-600 dark:text-emerald-400" : liveData.supplyTemp === "Gagal Polling API" ? "text-amber-500 font-bold text-sm sm:text-base" : "text-rose-500 font-bold text-sm sm:text-base", 
            bg: "bg-emerald-500/10" 
          },
          { 
            label: "Return Temp", 
            val: typeof liveData.returnTemp === "number" ? `${liveData.returnTemp.toFixed(1)} °C` : liveData.returnTemp, 
            base: `${baselines.RTN_WTR_TEMP.toFixed(1)} °C`, 
            color: typeof liveData.returnTemp === "number" ? "text-blue-600 dark:text-blue-400" : liveData.returnTemp === "Gagal Polling API" ? "text-amber-500 font-bold text-sm sm:text-base" : "text-rose-500 font-bold text-sm sm:text-base", 
            bg: "bg-blue-500/10" 
          },
          { 
            label: "Delta T", 
            val: typeof deltaT === "number" ? `${deltaT.toFixed(1)} °C` : deltaT, 
            base: `${(baselines.RTN_WTR_TEMP - baselines.SPLY_WTR_TEMP).toFixed(1)} °C`, 
            color: typeof deltaT === "number" ? "text-indigo-600 dark:text-indigo-400" : deltaT === "Gagal Polling API" ? "text-amber-500 font-bold text-sm sm:text-base" : "text-rose-500 font-bold text-sm sm:text-base", 
            bg: "bg-indigo-500/10" 
          },
          { 
            label: "Ambient Temp", 
            val: typeof liveData.ambientTemp === "number" ? `${liveData.ambientTemp.toFixed(1)} °C` : liveData.ambientTemp, 
            base: typeof liveData.ambientHumidity === "number" ? null : "30.0 °C",
            subtext:
              typeof liveData.ambientHumidity === "number"
                ? `RH ${liveData.ambientHumidity.toFixed(0)}%${typeof (liveData as any).ambientIlluminance === "number" ? ` · ${Math.round((liveData as any).ambientIlluminance).toLocaleString("id-ID")} lux` : ""}`
                : undefined,
            color: typeof liveData.ambientTemp === "number" ? "text-amber-600 dark:text-amber-400" : liveData.ambientTemp === "Gagal Polling API" ? "text-amber-500 font-bold text-sm sm:text-base" : "text-rose-500 font-bold text-sm sm:text-base", 
            bg: "bg-amber-500/10" 
          },
          { 
            label: "CT Efficiency", 
            val: typeof liveData.ctEfficiency === "number" ? `${liveData.ctEfficiency.toFixed(1)} %` : liveData.ctEfficiency, 
            base: "92.0 %", 
            color: typeof liveData.ctEfficiency === "number" ? "text-purple-600 dark:text-purple-400" : liveData.ctEfficiency === "Gagal Polling API" ? "text-amber-500 font-bold text-sm sm:text-base" : "text-rose-500 font-bold text-sm sm:text-base", 
            bg: "bg-purple-500/10" 
          },
          { 
            label: "Total Energy", 
            val: typeof liveData.totalEnergy === "number" ? `${liveData.totalEnergy.toLocaleString()} kWh` : liveData.totalEnergy, 
            base: "N/A", 
            color: typeof liveData.totalEnergy === "number" ? "text-sky-600 dark:text-sky-400" : liveData.totalEnergy === "Gagal Polling API" ? "text-amber-500 font-bold text-sm sm:text-base" : "text-rose-500 font-bold text-sm sm:text-base", 
            bg: "bg-sky-500/10" 
          }
        ].map((card, idx) => (
          <div
            key={idx}
            className="flex flex-col justify-between p-4 bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl transition-all duration-300 hover:scale-[1.02] hover:shadow-lg dark:hover:shadow-sky-950/20 shadow-sm"
          >
            <div className="text-xs uppercase tracking-wider text-[#47729f] dark:text-slate-400 font-extrabold">
              {card.label}
            </div>
            <div className={`mt-2 text-2xl sm:text-[26px] font-extrabold tracking-tight leading-tight ${card.color}`}>
              {card.val}
            </div>
            <div className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 font-medium">
              <span className={`w-2 h-2 rounded-full shrink-0 ${card.bg}`} />
              <span>{(card as any).subtext ? (card as any).subtext : `Base: ${card.base}`}</span>
            </div>
          </div>
        ))}
      </div>

      {subTab === "telemetry" ? (
        /* =================== TELEMETRY & OVERVIEW VIEW =================== */
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Live Telemetry Table */}
            <div className="lg:col-span-2 bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-6 shadow-sm transition-colors duration-300">
              <div className="mb-4 flex items-center justify-between border-b border-[#acd3ff]/50 dark:border-slate-800/50 pb-3">
                <h3 className="text-base font-bold text-[#002b5c] dark:text-slate-100 flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                  Live Process Telemetry
                </h3>
                <span className="text-xs text-[#47729f] dark:text-slate-500 font-mono">
                  Updates every 3s
                </span>
              </div>
              <div className="overflow-x-auto scrollbar-thin">
                <table className="w-full min-w-[520px] text-left text-sm border-collapse">
                  <thead>
                    <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800/50 text-xs uppercase tracking-wider text-[#47729f] dark:text-slate-400 font-extrabold">
                      <th className="pb-2.5">Parameter</th>
                      <th className="pb-2.5 text-right">Current</th>
                      <th className="pb-2.5 text-right">Average</th>
                      <th className="pb-2.5 text-right">Baseline</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-900 font-medium text-[#002b5c] dark:text-slate-200">
                    {telemetryRows.map((row: any, idx: number) => (
                      <tr key={idx} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/20 transition-colors">
                        <td className="py-3 text-sm font-semibold">{row.name}</td>
                        <td className={`py-3 text-right font-mono font-bold text-sm ${row.alert ? "text-rose-500 animate-pulse" : ""}`}>
                          {row.val}
                        </td>
                        <td className="py-3 text-right font-mono text-sm text-[#47729f] dark:text-slate-400">{row.avg}</td>
                        <td className="py-3 text-right font-mono text-sm text-slate-500 dark:text-slate-400">{row.base}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Latest Alarms Card */}
            <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-6 shadow-sm flex flex-col justify-between transition-colors duration-300">
              <div>
                <div className="mb-4 flex items-center justify-between border-b border-[#acd3ff]/50 dark:border-slate-800/50 pb-3">
                  <h3 className="text-base font-bold text-[#002b5c] dark:text-slate-100 flex items-center gap-2">
                    <svg className="w-5 h-5 text-rose-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                    </svg>
                    Latest Active Alarms
                  </h3>
                </div>
                <div className="space-y-3">
                  {allActiveAlarms.length > 0 ? (
                    allActiveAlarms.slice(0, 5).map((alarm) => {
                      const isCritical = alarm.description.toLowerCase().includes("critical") || alarm.description.toLowerCase().includes("overdue");
                      const isMajor = alarm.description.toLowerCase().includes("trip") || alarm.description.toLowerCase().includes("high");
                      const type = isCritical ? "Critical" : isMajor ? "Major" : "Alarm";
                      const tone = isCritical
                        ? "bg-rose-500/10 text-rose-500 border border-rose-500/30"
                        : isMajor
                        ? "bg-orange-500/10 text-orange-500 border border-orange-500/30"
                        : "bg-amber-500/10 text-amber-600 border border-amber-500/30";

                      return (
                        <div key={alarm.id} className="flex items-start justify-between gap-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-800 hover:border-sky-300 dark:hover:border-slate-700 transition">
                          <div className="space-y-1 min-w-0">
                            <div className="text-[13px] font-bold text-[#002b5c] dark:text-slate-100 line-clamp-2">
                              {formatAlarmMessage(alarm.description, alarm.equipment)}
                            </div>
                            <div className="text-xs text-[#47729f] dark:text-slate-400 font-mono">
                              {alarm.equipment} | {alarm.timestamp}
                            </div>
                          </div>
                          <span className={`text-[11px] font-extrabold uppercase px-2 py-0.5 rounded-md shrink-0 ${tone}`}>
                            {type}
                          </span>
                        </div>
                      );
                    })
                  ) : (
                    <div className="py-6 text-center text-sm text-[#47729f] dark:text-slate-500 italic font-semibold">
                      No active alarms. System operating normal.
                    </div>
                  )}
                </div>
              </div>
              <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-900 text-center">
                <Link
                  to={`/machines/${groupId}/${unitId}/alarm`}
                  className="text-[13px] font-bold text-[#1f6fb5] hover:text-[#002b5c] dark:hover:text-slate-200 hover:underline"
                >
                  View All Alarms &rarr;
                </Link>
              </div>
            </div>
          </div>

          {/* Cooling Tower details grid */}
          {unitId.startsWith("cooling-water") && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[
              { id: "CT-1", data: liveData.ct1, color: "from-emerald-500/10 to-teal-500/10" },
              { id: "CT-2", data: liveData.ct2, color: "from-blue-500/10 to-cyan-500/10" },
              { id: "CT-3", data: liveData.ct3, color: "from-indigo-500/10 to-purple-500/10" }
            ].map((ct) => {
              const isCtRunning = ct.data.fanStatus === "ON" || ct.data.motorStatus === "ON";
              const isCtOffline = ct.data.fanStatus === "Belum Ada API" || ct.data.fanStatus === "xx" || ct.data.fanStatus === "Gagal Polling API" || ct.data.motorStatus === "Belum Ada API" || ct.data.motorStatus === "xx" || ct.data.motorStatus === "Gagal Polling API";
              
              const isValErr = (val: any) => val === "Belum Ada API" || val === "xx" || val === "Gagal Polling API";
              const showVal = (val: any, unitStr = "") => {
                if (val === "Belum Ada API") return "Belum Ada API";
                if (val === "Gagal Polling API") return "Gagal Polling API";
                if (val === "xx") return "xx";
                if (typeof val === "number") return `${val.toFixed(1)} ${unitStr}`.trim();
                return `${val} ${unitStr}`.trim();
              };

              return (
                <div
                  key={ct.id}
                  className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl overflow-hidden shadow-sm hover:shadow-md transition duration-300 flex flex-col"
                >
                  <div className={`p-4 bg-gradient-to-r ${ct.color} border-b border-[#acd3ff]/50 dark:border-slate-800/50 flex items-center justify-between`}>
                    <h4 className="font-bold text-[#002b5c] dark:text-slate-100 flex items-center gap-2">
                      <span className={`w-2.5 h-2.5 rounded-full ${isCtOffline ? "bg-amber-500 animate-pulse" : isCtRunning ? "bg-emerald-500 animate-pulse" : "bg-amber-500"}`} />
                      Cooling Tower {ct.id}
                    </h4>
                    {isCtOffline ? (
                      <div className="flex items-center gap-1.5 text-xs text-amber-500 font-bold bg-amber-500/10 px-2 py-0.5 rounded-full">
                        {ct.data.fanStatus === "Gagal Polling API" || ct.data.motorStatus === "Gagal Polling API" ? "GAGAL POLLING API" : "OFFLINE"}
                      </div>
                    ) : isCtRunning ? (
                      <div className="flex items-center gap-1.5 text-xs text-[#087f5b] dark:text-emerald-400 font-bold bg-[#dff4ea] dark:bg-emerald-500/10 px-2 py-0.5 rounded-full">
                        <svg className="w-3.5 h-3.5 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                          <path d="M12 2v20M2 12h20" strokeLinecap="round" />
                        </svg>
                        RUNNING
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400 font-bold bg-amber-500/15 px-2 py-0.5 rounded-full">
                        STOPPED
                      </div>
                    )}
                  </div>
                  <div className="p-4 grid grid-cols-2 gap-3 text-xs flex-1">
                    {[
                      { label: "Fan Status", value: ct.data.fanStatus, base: "ON", highlight: ct.data.fanStatus === "ON" ? "text-emerald-500 font-bold" : (ct.data.fanStatus === "OFF" ? "text-slate-500 font-bold" : "text-rose-500 font-bold") },
                      { label: "Fan Speed", value: showVal(ct.data.fanSpeed, "RPM"), base: "1400 RPM", highlight: isValErr(ct.data.fanSpeed) ? "text-rose-500 font-bold" : "" },
                      { label: "Motor Status", value: ct.data.motorStatus, base: "ON", highlight: ct.data.motorStatus === "ON" ? "text-emerald-500 font-bold" : (ct.data.motorStatus === "OFF" ? "text-slate-500 font-bold" : "text-rose-500 font-bold") },
                      { label: "Motor Current (Fan)", value: showVal(ct.data.motorCurrent, "A"), base: "40.0 A", highlight: isValErr(ct.data.motorCurrent) ? "text-rose-500 font-bold" : "" },
                      { label: "Motor Current (Sirkulasi)", value: showVal(ct.data.sirkCurrent, "A"), base: "20.0 A", highlight: isValErr(ct.data.sirkCurrent) ? "text-rose-500 font-bold" : "" },
                      { label: "Motor Power", value: showVal(ct.data.motorPower, "kW"), base: "22.0 kW", highlight: isValErr(ct.data.motorPower) ? "text-rose-500 font-bold" : "" },
                      { label: "Discharge Press", value: showVal(ct.data.pressure, "bar"), base: "2.20 bar", highlight: isValErr(ct.data.pressure) ? "text-rose-500 font-bold" : "" },
                      { label: "Vibra Fan", value: showVal(ct.data.vibraFan, "mm/s"), base: "2.00 mm/s", highlight: isValErr(ct.data.vibraFan) ? "text-rose-500 font-bold" : "" },
                      {
                        label: "Vibra Motor Sirk",
                        value: showVal(ct.data.vibraMotor, "mm/s"),
                        base: "≤ 4.50 mm/s",
                        vibAxes:
                          (ct.data as any).vibraAxes &&
                          ((ct.data as any).vibraAxes.x !== null || (ct.data as any).vibraAxes.y !== null || (ct.data as any).vibraAxes.z !== null)
                            ? (ct.data as any).vibraAxes
                            : null,
                        highlight: isValErr(ct.data.vibraMotor)
                          ? "text-rose-500 font-bold"
                          : typeof ct.data.vibraMotor === "number" && ct.data.vibraMotor >= 7.1
                            ? "text-rose-500 font-bold"
                            : typeof ct.data.vibraMotor === "number" && ct.data.vibraMotor >= 4.5
                              ? "text-amber-500 font-bold"
                              : "text-emerald-600 dark:text-emerald-400 font-bold"
                      },
                      { label: "Running Hours", value: typeof ct.data.runningHours === "number" ? `${ct.data.runningHours.toLocaleString()} hrs` : ct.data.runningHours, base: "—", highlight: isValErr(ct.data.runningHours) ? "text-rose-500 font-bold" : "" }
                    ].map((row: any, rIdx) => (
                      <div
                        key={rIdx}
                        className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/30 border border-slate-100 dark:border-slate-900/50 flex flex-col justify-between min-w-0"
                      >
                        <span className="text-xs text-[#47729f] dark:text-slate-400 font-semibold">
                          {row.label}
                        </span>
                        <span className={`mt-1 font-bold font-mono text-[15px] ${row.highlight ?? "text-[#002b5c] dark:text-slate-200"}`}>
                          {row.value}
                        </span>
                        {row.vibAxes ? (
                          <div className="mt-1 space-y-0.5 text-[11px] text-slate-600 dark:text-slate-400 font-mono leading-snug">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="whitespace-nowrap">X {row.vibAxes.x ?? "—"}</span>
                              <span className="whitespace-nowrap">Y {row.vibAxes.y ?? "—"}</span>
                              <span className="whitespace-nowrap">Z {row.vibAxes.z ?? "—"}</span>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-x-2 text-[10.5px] text-slate-500 dark:text-slate-400">
                              {row.vibAxes.temp !== null && (
                                <span className="whitespace-nowrap">Temp: {row.vibAxes.temp}°C</span>
                              )}
                              <span className="whitespace-nowrap">Base: {row.base}</span>
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                            Base: {row.base}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          )}
        </div>
      ) : (
        /* =================== PROCESS & TANKS VIEW =================== */
        <div className="space-y-6">
          {/* Progress Indicators & Tanks cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            {/* Cooling Tank Card */}
            <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-5 shadow-sm transition-colors duration-300">
              <h4 className="text-sm font-extrabold text-[#002b5c] dark:text-slate-100 flex items-center gap-2 border-b border-[#acd3ff]/30 pb-2 mb-3">
                <span className="w-2.5 h-2.5 rounded-full bg-sky-500" />
                COOLING TANK
              </h4>
              <div className="space-y-3">
                {[
                  { label: "pH Level", rawVal: liveData.coolingTank.ph, suffix: "", max: 14, barColor: "bg-emerald-500" },
                  { label: "TDS", rawVal: liveData.coolingTank.tds, suffix: " ppm", max: 2000, barColor: "bg-sky-500" },
                  { label: "Conductivity", rawVal: liveData.coolingTank.cond, suffix: " µS/cm", max: 3000, barColor: "bg-blue-600" },
                  { label: "Tank Level", rawVal: liveData.coolingTank.lvl, suffix: " %", max: 100, barColor: "bg-indigo-500" },
                  { label: "Temperature", rawVal: liveData.coolingTank.temp, suffix: " °C", max: 50, barColor: "bg-amber-500" }
                ].map((item, idx) => {
                  const isOffline = item.rawVal === "API TIDAK TERKIRIM" || item.rawVal === "Belum Ada API" || item.rawVal === "Gagal Polling API" || item.rawVal === "xx";
                  const val = isOffline ? item.rawVal : `${typeof item.rawVal === "number" ? item.rawVal.toFixed(1) : item.rawVal}${item.suffix}`;
                  const fill = isOffline ? 0 : (typeof item.rawVal === "number" ? (item.rawVal / item.max) * 100 : 0);

                  return (
                    <div key={idx} className="space-y-1.5">
                      <div className="flex justify-between text-[13px] font-bold text-slate-600 dark:text-slate-300">
                        <span>{item.label}</span>
                        <span className={`font-mono ${isOffline ? (item.rawVal === "Gagal Polling API" ? "text-amber-500 font-bold" : "text-rose-500 font-bold") : "text-[#002b5c] dark:text-slate-100"}`}>{val}</span>
                      </div>
                      <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2.5 overflow-hidden">
                        <div className={`h-full ${item.barColor} rounded-full transition-all duration-500`} style={{ width: `${fill}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Makeup Water Card */}
            <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-5 shadow-sm transition-colors duration-300">
              <h4 className="text-sm font-extrabold text-[#002b5c] dark:text-slate-100 flex items-center gap-2 border-b border-[#acd3ff]/30 pb-2 mb-3">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                MAKEUP WATER
              </h4>
              <div className="space-y-3">
                {[
                  { label: "pH Level", rawVal: liveData.makeupWater.ph, suffix: "", max: 14, barColor: "bg-emerald-500" },
                  { label: "TDS", rawVal: liveData.makeupWater.tds, suffix: " ppm", max: 1000, barColor: "bg-teal-500" },
                  { label: "Flow Rate", rawVal: liveData.makeupWater.flow, suffix: " m³/h", max: 10, barColor: "bg-sky-500" },
                  { label: "Makeup Volume", rawVal: liveData.makeupWater.vol, suffix: " m³", max: 100, barColor: "bg-blue-600" }
                ].map((item, idx) => {
                  const isOffline = item.rawVal === "API TIDAK TERKIRIM" || item.rawVal === "Belum Ada API" || item.rawVal === "Gagal Polling API" || item.rawVal === "xx";
                  const val = isOffline ? item.rawVal : `${typeof item.rawVal === "number" ? item.rawVal.toFixed(1) : item.rawVal}${item.suffix}`;
                  const fill = isOffline ? 0 : (typeof item.rawVal === "number" ? (item.rawVal / item.max) * 100 : 0);

                  return (
                    <div key={idx} className="space-y-1.5">
                      <div className="flex justify-between text-[13px] font-bold text-slate-600 dark:text-slate-300">
                        <span>{item.label}</span>
                        <span className={`font-mono ${isOffline ? (item.rawVal === "Gagal Polling API" ? "text-amber-500 font-bold" : "text-rose-500 font-bold") : "text-[#002b5c] dark:text-slate-100"}`}>{val}</span>
                      </div>
                      <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2.5 overflow-hidden">
                        <div className={`h-full ${item.barColor} rounded-full transition-all duration-500`} style={{ width: `${fill}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Chemical Dosing System Card */}
            <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-5 shadow-sm transition-colors duration-300">
              <h4 className="text-sm font-extrabold text-[#002b5c] dark:text-slate-100 flex items-center gap-2 border-b border-[#acd3ff]/30 pb-2 mb-3">
                <span className="w-2.5 h-2.5 rounded-full bg-purple-500" />
                CHEMICAL DOSING
              </h4>
              <div className="space-y-4">
                {/* Pump A */}
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-100 dark:border-slate-800">
                  <div className="flex justify-between items-center mb-1.5">
                    <span className="text-[13px] font-extrabold text-[#002b5c] dark:text-slate-200">Dosing Pump A</span>
                    <span className={`text-[11px] px-2 py-0.5 rounded font-bold ${isOfflineVal(liveData.dosingA.status) ? "bg-rose-500/10 text-rose-500" : "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 animate-pulse"}`}>
                      {liveData.dosingA.status}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 text-xs text-[#47729f] dark:text-slate-400 font-mono">
                    <div>
                      <div>Flow Rate</div>
                      <div className={`font-bold ${isOfflineVal(liveData.dosingA.flow) ? "text-rose-500" : "text-[#002b5c] dark:text-slate-200"}`}>
                        {isOfflineVal(liveData.dosingA.flow) ? liveData.dosingA.flow : `${typeof liveData.dosingA.flow === "number" ? liveData.dosingA.flow.toFixed(1) : liveData.dosingA.flow} L/h`}
                      </div>
                    </div>
                    <div>
                      <div>Run Hrs</div>
                      <div className={`font-bold ${isOfflineVal(liveData.dosingA.hrs) ? "text-rose-500" : "text-[#002b5c] dark:text-slate-200"}`}>
                        {isOfflineVal(liveData.dosingA.hrs) ? liveData.dosingA.hrs : `${typeof liveData.dosingA.hrs === "number" ? liveData.dosingA.hrs.toLocaleString() : liveData.dosingA.hrs} h`}
                      </div>
                    </div>
                    <div>
                      <div>Daily Cons</div>
                      <div className={`font-bold ${isOfflineVal(liveData.dosingA.cons) ? "text-rose-500" : "text-[#002b5c] dark:text-slate-200"}`}>
                        {isOfflineVal(liveData.dosingA.cons) ? liveData.dosingA.cons : `${typeof liveData.dosingA.cons === "number" ? liveData.dosingA.cons.toFixed(1) : liveData.dosingA.cons} L/d`}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Pump B */}
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-100 dark:border-slate-800">
                  <div className="flex justify-between items-center mb-1.5">
                    <span className="text-[13px] font-extrabold text-[#002b5c] dark:text-slate-200">Dosing Pump B</span>
                    <span className={`text-[11px] px-2 py-0.5 rounded font-bold ${isOfflineVal(liveData.dosingB.status) ? "bg-rose-500/10 text-rose-500" : "bg-slate-500/10 text-slate-500 border border-slate-500/20"}`}>
                      {liveData.dosingB.status}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 text-xs text-[#47729f] dark:text-slate-400 font-mono">
                    <div>
                      <div>Flow Rate</div>
                      <div className={`font-bold ${isOfflineVal(liveData.dosingB.flow) ? "text-rose-500" : "text-[#002b5c] dark:text-slate-200"}`}>
                        {isOfflineVal(liveData.dosingB.flow) ? liveData.dosingB.flow : `${typeof liveData.dosingB.flow === "number" ? liveData.dosingB.flow.toFixed(1) : liveData.dosingB.flow} L/h`}
                      </div>
                    </div>
                    <div>
                      <div>Run Hrs</div>
                      <div className={`font-bold ${isOfflineVal(liveData.dosingB.hrs) ? "text-rose-500" : "text-[#002b5c] dark:text-slate-200"}`}>
                        {isOfflineVal(liveData.dosingB.hrs) ? liveData.dosingB.hrs : `${typeof liveData.dosingB.hrs === "number" ? liveData.dosingB.hrs.toLocaleString() : liveData.dosingB.hrs} h`}
                      </div>
                    </div>
                    <div>
                      <div>Daily Cons</div>
                      <div className={`font-bold ${isOfflineVal(liveData.dosingB.cons) ? "text-rose-500" : "text-[#002b5c] dark:text-slate-200"}`}>
                        {isOfflineVal(liveData.dosingB.cons) ? liveData.dosingB.cons : `${typeof liveData.dosingB.cons === "number" ? liveData.dosingB.cons.toFixed(1) : liveData.dosingB.cons} L/d`}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Blowdown Water Card */}
            <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-5 shadow-sm transition-colors duration-300">
              <h4 className="text-sm font-extrabold text-[#002b5c] dark:text-slate-100 flex items-center gap-2 border-b border-[#acd3ff]/30 pb-2 mb-3">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
                BLOWDOWN WATER
              </h4>
              <div className="space-y-4">
                <div className="flex justify-between items-center">
                  <span className="text-[13px] font-bold text-slate-600 dark:text-slate-300">Operation Status</span>
                  <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${isOfflineVal(liveData.blowdown.status) ? "bg-rose-500/10 text-rose-500 border-rose-500/20" : "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"}`}>
                    {liveData.blowdown.status}
                  </span>
                </div>
                {[
                  { label: "Accumulated Vol", rawVal: liveData.blowdown.vol, suffix: " m³", max: 50, barColor: "bg-amber-600" }
                ].map((item, idx) => {
                  const isOffline = isOfflineVal(item.rawVal);
                  const val = isOffline ? item.rawVal : `${typeof item.rawVal === "number" ? item.rawVal.toFixed(1) : item.rawVal}${item.suffix}`;
                  const fill = isOffline ? 0 : (typeof item.rawVal === "number" ? (item.rawVal / item.max) * 100 : 0);

                  return (
                    <div key={idx} className="space-y-1.5">
                      <div className="flex justify-between text-[13px] font-bold text-slate-600 dark:text-slate-300">
                        <span>{item.label}</span>
                        <span className={`font-mono ${isOffline ? "text-rose-500 font-bold" : "text-[#002b5c] dark:text-slate-100"}`}>{val}</span>
                      </div>
                      <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2.5 overflow-hidden">
                        <div className={`h-full ${item.barColor} rounded-full transition-all duration-500`} style={{ width: `${fill}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* pH & TDS Temp Supply 24H Line Chart */}
          <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-5 shadow-sm transition-colors duration-300">
            <h4 className="text-base font-extrabold text-[#002b5c] dark:text-slate-100 mb-4 border-b border-[#acd3ff]/30 pb-2.5">
              pH, TDS Supply, Supply Water Temp Trend
            </h4>
            <div className="h-72 min-h-0">
              <Line data={processChartData} options={chartOptions} />
            </div>
          </div>

          {/* Area Equipment Status Table */}
          <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-5 shadow-sm transition-colors duration-300">
            <h4 className="text-base font-extrabold text-[#002b5c] dark:text-slate-100 mb-4 border-b border-[#acd3ff]/30 pb-2.5">
              Equipment Status & Area Matrix
            </h4>
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[820px] text-left text-[13px] border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800/50 text-xs uppercase tracking-wider text-[#47729f] dark:text-slate-400 font-extrabold">
                    <th className="pb-3 px-3">Area / Loop</th>
                    <th className="pb-3 px-3">Status</th>
                    <th className="pb-3 px-3 text-right">Flow (m³/h)</th>
                    <th className="pb-3 px-3 text-right">Pressure (bar)</th>
                    <th className="pb-3 px-3 text-right">Current (A)</th>
                    <th className="pb-3 px-3 text-right">Power (kW)</th>
                    <th className="pb-3 px-3 text-right">Vibra (mm/s)</th>
                    <th className="pb-3 px-3 text-right">Temp (°C)</th>
                    <th className="pb-3 px-3 text-right">Run Hrs</th>
                    <th className="pb-3 px-3 text-center">Maint.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-900 font-medium text-[#002b5c] dark:text-slate-200">
                  {liveData.equipment.map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/20 transition-colors">
                      <td className="py-3.5 px-3 font-bold">{row.area}</td>
                      <td className="py-3.5 px-3">
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded text-xs font-bold ${row.status === "Running"
                            ? "bg-emerald-500/15 text-emerald-500"
                            : row.status === "Stopped"
                            ? "bg-amber-500/15 text-amber-500"
                            : "bg-rose-500/15 text-rose-500"
                          }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${row.status === "Running" ? "bg-emerald-500 animate-pulse" : row.status === "Stopped" ? "bg-amber-500" : "bg-rose-500"}`} />
                          {row.status}
                        </span>
                      </td>
                      <td className={`py-3.5 px-3 text-right font-mono ${isOfflineVal(row.flow) ? "text-rose-500 font-bold" : ""}`}>
                        {typeof row.flow === "number" ? row.flow.toFixed(1) : row.flow}
                      </td>
                      <td className={`py-3.5 px-3 text-right font-mono ${isOfflineVal(row.press) ? "text-rose-500 font-bold" : ""}`}>
                        {typeof row.press === "number" ? row.press.toFixed(2) : row.press}
                      </td>
                      <td className={`py-3.5 px-3 text-right font-mono ${isOfflineVal(row.curr) ? "text-rose-500 font-bold" : ""}`}>
                        {typeof row.curr === "number" ? row.curr.toFixed(1) : row.curr}
                      </td>
                      <td className={`py-3.5 px-3 text-right font-mono ${isOfflineVal(row.pow) ? "text-rose-500 font-bold" : ""}`}>
                        {typeof row.pow === "number" ? row.pow.toFixed(1) : row.pow}
                      </td>
                      <td className={`py-3.5 px-3 text-right font-mono font-bold ${isOfflineVal(row.vib) ? "text-rose-500" : typeof row.vib === "number" && row.vib >= 7.1 ? "text-rose-500" : typeof row.vib === "number" && row.vib >= 4.5 ? "text-amber-500" : "text-sky-500"}`}>
                        <div>{typeof row.vib === "number" ? row.vib.toFixed(2) : row.vib}</div>
                        {(row as any).vibAxes &&
                          ((row as any).vibAxes.x !== null || (row as any).vibAxes.y !== null || (row as any).vibAxes.z !== null) && (
                            <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              X {(row as any).vibAxes.x ?? "—"} · Y {(row as any).vibAxes.y ?? "—"} · Z {(row as any).vibAxes.z ?? "—"}
                              {(row as any).vibAxes.temp !== null ? ` · ${(row as any).vibAxes.temp}°C` : ""}
                            </div>
                          )}
                      </td>
                      <td className={`py-3.5 px-3 text-right font-mono font-bold ${isOfflineVal(row.temp) ? "text-rose-500" : "text-orange-500"}`}>
                        {typeof row.temp === "number" ? row.temp.toFixed(1) : row.temp}
                      </td>
                      <td className={`py-3.5 px-3 text-right font-mono ${isOfflineVal(row.hrs) ? "text-rose-500 font-bold" : "text-[#47729f] dark:text-slate-400"}`}>
                        {typeof row.hrs === "number" ? row.hrs.toLocaleString() : row.hrs}
                      </td>
                      <td className="py-3.5 px-3 text-center">
                        <span className={`inline-block px-2.5 py-0.5 rounded text-xs font-bold ${row.maint === "Good"
                            ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                            : isOfflineVal(row.maint)
                            ? "bg-rose-500/10 text-rose-500 font-bold"
                            : "bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20"
                          }`}>
                          {row.maint}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function HvacOverview({
  unitId,
  theme,
  isDark,
  machineConfig,
  category
}: {
  unitId: string;
  theme: string;
  isDark: boolean;
  machineConfig?: any;
  category?: any;
}) {
  const machine = getUnitById(unitId);
  const groupId = machine?.groupId || "hvac";

  const config = useMemo<HvacConfig>(() => {
    const saved = localStorage.getItem(`scada.config.hvac.${unitId}`);
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) { }
    }
    return DEFAULT_HVAC_CONFIG;
  }, [unitId]);

  // Live retained-sample state from the 3 APIs
  const [retainLive, setRetainLive] = useState<any>({
    PLC1_AHU1_Utl: {},
    PLC2_AHU2: {},
    PLC2_AHU3: {},
  });

  useEffect(() => {
    let isMounted = true;
    const fetchRetain = async () => {
      try {
        const res = await getJson<{ data: any }>("/operations/hvac/retained-sample/live");
        if (res?.data && isMounted) {
          setRetainLive(res.data);
          return;
        }
      } catch {
        // ignore
      }

      // Direct fallback
      try {
        const directFetch = async (ep: string) => {
          const controller = new AbortController();
          const id = setTimeout(() => controller.abort(), 1500);
          const res = await fetch(`http://10.3.164.3:8088/system/webdev/Utility_Dashboard/${ep}`, { signal: controller.signal });
          clearTimeout(id);
          return await res.json();
        };
        const [d1, d2, d3] = await Promise.all([
          directFetch("hvac_retain_plc1").catch(() => null),
          directFetch("hvac_retain_plc2_2").catch(() => null),
          directFetch("hvac_retain_plc2_3").catch(() => null)
        ]);
        if ((d1 || d2 || d3) && isMounted) {
          setRetainLive({
            PLC1_AHU1_Utl: d1?.PLC1_AHU1_Utl || d1 || {},
            PLC2_AHU2: d2?.PLC2_AHU2 || d2 || {},
            PLC2_AHU3: d3?.PLC2_AHU3 || d3 || {}
          });
        }
      } catch {
        // ignore
      }
    };

    fetchRetain();
    const interval = setInterval(fetchRetain, 4000);

    const socket = getSocket();
    const handleLive = (data: any) => {
      if (data && isMounted) setRetainLive((prev: any) => ({ ...prev, ...data }));
    };
    socket.on("hvac:retain_live", handleLive);
    socket.on("hvac:live_update", handleLive);

    return () => {
      isMounted = false;
      clearInterval(interval);
      socket.off("hvac:retain_live", handleLive);
      socket.off("hvac:live_update", handleLive);
    };
  }, []);

  const plc1 = retainLive.PLC1_AHU1_Utl || {};
  const plc2 = retainLive.PLC2_AHU2 || {};
  const plc3 = retainLive.PLC2_AHU3 || {};

  const pNum = (v: any): number | null => (typeof v === "number" && !isNaN(v) ? v : (typeof v === "string" && v !== "" && !isNaN(Number(v)) ? Number(v) : null));
  const pBool = (v: any): boolean => Boolean(v);

  // AHU-01 live data
  const ahu01 = {
    temp1: pNum(plc1.ACT_RTx_1A),
    temp2: pNum(plc1.ACT_RTx_1B),
    rh1: pNum(plc1.ACT_RHx_1A),
    rh2: pNum(plc1.ACT_RHx_1B),
    rat: pNum(plc1.ACT_RATx_1),
    rah: pNum(plc1.ACT_RAHx_1),
    fanRunning: pBool(plc1.xIND_RUN_SF01),
    fanSpd: pNum(plc1.ACT_SF01_SPD),
    fanCur: pNum(plc1.ACT_SF01_CUR),
    fanCap: pNum(plc1.ACT_SF01_CAP),
    heaterRunning: pBool(plc1.xIND_RUN_EH01),
    heaterCap: pNum(plc1.ACT_EH01_CAP),
    humidifierRunning: pBool(plc1.xIND_RUN_HF01),
    connected: plc1.Connected !== undefined ? Boolean(plc1.Connected) : true,
  };

  // AHU-02 live data
  const ahu02 = {
    temp1: pNum(plc2.ACT_RTx_2A),
    temp2: pNum(plc2.ACT_RTx_2B),
    rh1: pNum(plc2.ACT_RHx_2A),
    rh2: pNum(plc2.ACT_RHx_2B),
    rat: pNum(plc2.ACT_RATx_2),
    rah: pNum(plc2.ACT_RAHx_2),
    fanA: pBool(plc2.xIND_RUN_SF02A),
    fanASpd: pNum(plc2.ACT_SF02A_SPD),
    fanB: pBool(plc2.xIND_RUN_SF02B),
    fanBSpd: pNum(plc2.ACT_SF02B_SPD),
    fanBCur: pNum(plc2.ACT_SF02B_CUR),
    fanCap: pNum(plc2.ACT_SF02_CAP),
    cuA: pBool(plc2.xIND_RUN_CU02A),
    cuB: pBool(plc2.xIND_RUN_CU02B),
    heaterRunning: pBool(plc2.xIND_RUN_EH02),
    heaterCap: pNum(plc2.ACT_EH02_CAP),
    connected: plc2.Connected !== undefined ? Boolean(plc2.Connected) : true,
  };

  // AHU-03 live data (from API 3)
  const ahu03 = {
    temp1: pNum(plc3.ACT_RTx_3A),
    temp2: pNum(plc3.ACT_RTx_3B),
    connected: plc3.Connected !== undefined ? Boolean(plc3.Connected) : true,
  };

  // Central Utility live data
  const utility = {
    humiPump: pBool(plc1.xIND_RUN_HP),
    connected: plc1.Connected !== undefined ? Boolean(plc1.Connected) : true,
  };

  const formatVal = (num: number | null, unit: string = "", decimals = 1): string => {
    if (num === null || num === undefined) return "—";
    return `${num.toFixed(decimals)}${unit}`;
  };

  const [timeStr, setTimeStr] = useState("");
  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setTimeStr(now.toLocaleString("en-US", {
        weekday: "short",
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
      }).replace(/,/g, ""));
    };
    updateTime();
    const clockTimer = setInterval(updateTime, 1000);
    return () => clearInterval(clockTimer);
  }, []);

  const allConnected = ahu01.connected && ahu02.connected && ahu03.connected;

  return (
    <div className="space-y-6">
      {/* Top Header Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-8 gap-3 bg-slate-900 border border-slate-800 rounded-xl p-3 text-white font-semibold text-[11px] items-center">
        <div className="flex flex-col px-2 py-1 border-r border-slate-800 col-span-2">
          <span className="text-[9px] uppercase tracking-wider text-slate-500 font-extrabold">DATE / TIME</span>
          <span className="font-mono text-xs text-sky-400 font-bold truncate mt-0.5">{timeStr}</span>
        </div>

        <div className={`flex items-center justify-center border rounded px-3 py-2 font-black tracking-widest text-xs uppercase ${allConnected ? "bg-emerald-500/20 text-emerald-500 border-emerald-500/30" : "bg-rose-500/20 text-rose-500 border-rose-500/30 animate-pulse"}`}>
          {allConnected ? "NORMAL" : "OFFLINE"}
        </div>

        <div className="flex flex-col items-center bg-slate-800/40 border border-slate-700/50 rounded px-2.5 py-1">
          <span className="text-[8px] text-slate-400 font-extrabold">PLC 1 (AHU-01)</span>
          <span className={`text-xs font-bold font-mono ${ahu01.connected ? "text-emerald-400" : "text-rose-400"}`}>
            {ahu01.connected ? "ONLINE" : "OFFLINE"}
          </span>
        </div>

        <div className="flex flex-col items-center bg-slate-800/40 border border-slate-700/50 rounded px-2.5 py-1">
          <span className="text-[8px] text-slate-400 font-extrabold">PLC 2 (AHU-02)</span>
          <span className={`text-xs font-bold font-mono ${ahu02.connected ? "text-emerald-400" : "text-rose-400"}`}>
            {ahu02.connected ? "ONLINE" : "OFFLINE"}
          </span>
        </div>

        <div className="flex flex-col items-center bg-slate-800/40 border border-slate-700/50 rounded px-2.5 py-1">
          <span className="text-[8px] text-slate-400 font-extrabold">PLC 2 (AHU-03)</span>
          <span className={`text-xs font-bold font-mono ${ahu03.connected ? "text-emerald-400" : "text-rose-400"}`}>
            {ahu03.connected ? "ONLINE" : "OFFLINE"}
          </span>
        </div>

        <div className="flex flex-col items-center bg-slate-800/40 border border-slate-700/50 rounded px-2.5 py-1">
          <span className="text-[8px] text-slate-400 font-extrabold">UTILITY PUMP</span>
          <span className={`text-xs font-bold font-mono ${utility.humiPump ? "text-cyan-400" : "text-slate-400"}`}>
            {utility.humiPump ? "RUNNING" : "STOPPED"}
          </span>
        </div>

        <div className="flex items-center justify-center bg-sky-500/20 text-sky-400 border border-sky-500/30 rounded px-3 py-2 font-bold text-xs uppercase">
          HVAC SCADA
        </div>
      </div>

      {/* 4 HVAC Machine Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Accelerated Stability Room (AHU-01) */}
        <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col transition hover:shadow-md">
          <div className="p-3.5 bg-slate-50 dark:bg-slate-900/60 border-b border-[#acd3ff]/30 dark:border-slate-800/40 flex items-center justify-between">
            <div>
              <span className="text-[9px] text-[#47729f] dark:text-slate-500 font-extrabold block">AHU-01 · ACCELERATED</span>
              <h4 className="text-xs font-bold text-[#002b5c] dark:text-slate-200 uppercase tracking-wide">ACCELERATED STABILITY ROOM</h4>
            </div>
            <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold border uppercase tracking-wider ${ahu01.connected ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20" : "bg-rose-500/10 text-rose-500 border-rose-500/20"}`}>
              {ahu01.connected ? "ONLINE" : "OFFLINE"}
            </span>
          </div>
          <div className="p-4 flex-grow flex flex-col justify-between flex-1">
            <div className="space-y-4">
              <div className="text-[10px] text-slate-400 font-bold font-mono">Target: 40°C ± 2°C · RH: 75%RH ± 5%</div>
              <div className="grid grid-cols-2 gap-3">
                <div className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[9px] text-slate-500 uppercase font-semibold">ROOM TEMP 1A</span>
                  <span className="text-lg font-extrabold text-[#002b5c] dark:text-slate-200 mt-1 font-mono">{formatVal(ahu01.temp1, " °C")}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[9px] text-slate-500 uppercase font-semibold">ROOM TEMP 1B</span>
                  <span className="text-lg font-extrabold text-[#002b5c] dark:text-slate-200 mt-1 font-mono">{formatVal(ahu01.temp2, " °C")}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[9px] text-slate-500 uppercase font-semibold">ROOM RH 1A</span>
                  <span className="text-lg font-extrabold text-[#002b5c] dark:text-slate-200 mt-1 font-mono">{formatVal(ahu01.rh1, " %")}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[9px] text-slate-500 uppercase font-semibold">ROOM RH 1B</span>
                  <span className="text-lg font-extrabold text-[#002b5c] dark:text-slate-200 mt-1 font-mono">{formatVal(ahu01.rh2, " %")}</span>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-900 mt-4">
              {[
                { label: "FAN", status: ahu01.fanRunning },
                { label: "HEATER", status: ahu01.heaterRunning },
                { label: "HUMID", status: ahu01.humidifierRunning }
              ].map((ind, iIdx) => (
                <div key={iIdx} className="flex flex-col items-center p-1 bg-slate-50 dark:bg-slate-900/50 rounded border border-slate-100 dark:border-slate-900">
                  <span className="text-[8px] font-bold text-slate-400 uppercase truncate w-full text-center">{ind.label}</span>
                  <span className={`w-2 h-2 rounded-full mt-1.5 ${ind.status ? "bg-emerald-500 animate-pulse" : "bg-slate-400 dark:bg-slate-600"}`} />
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Longterm Stability Room (AHU-02) */}
        <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col transition hover:shadow-md">
          <div className="p-3.5 bg-slate-50 dark:bg-slate-900/60 border-b border-[#acd3ff]/30 dark:border-slate-800/40 flex items-center justify-between">
            <div>
              <span className="text-[9px] text-[#47729f] dark:text-slate-500 font-extrabold block">AHU-02 · LONG-TERM</span>
              <h4 className="text-xs font-bold text-[#002b5c] dark:text-slate-200 uppercase tracking-wide">LONGTERM STABILITY ROOM</h4>
            </div>
            <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold border uppercase tracking-wider ${ahu02.connected ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20" : "bg-rose-500/10 text-rose-500 border-rose-500/20"}`}>
              {ahu02.connected ? "ONLINE" : "OFFLINE"}
            </span>
          </div>
          <div className="p-4 flex-grow flex flex-col justify-between flex-1">
            <div className="space-y-4">
              <div className="text-[10px] text-slate-400 font-bold font-mono">Target: 30°C ± 2°C · RH: 75%RH ± 5%</div>
              <div className="grid grid-cols-2 gap-3">
                <div className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[9px] text-slate-500 uppercase font-semibold">ROOM TEMP 2A</span>
                  <span className="text-lg font-extrabold text-[#002b5c] dark:text-slate-200 mt-1 font-mono">{formatVal(ahu02.temp1, " °C")}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[9px] text-slate-500 uppercase font-semibold">ROOM TEMP 2B</span>
                  <span className="text-lg font-extrabold text-[#002b5c] dark:text-slate-200 mt-1 font-mono">{formatVal(ahu02.temp2, " °C")}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[9px] text-slate-500 uppercase font-semibold">ROOM RH 2A</span>
                  <span className="text-lg font-extrabold text-[#002b5c] dark:text-slate-200 mt-1 font-mono">{formatVal(ahu02.rh1, " %")}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[9px] text-slate-500 uppercase font-semibold">ROOM RH 2B</span>
                  <span className="text-lg font-extrabold text-[#002b5c] dark:text-slate-200 mt-1 font-mono">{formatVal(ahu02.rh2, " %")}</span>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-5 gap-1 pt-2 border-t border-slate-100 dark:border-slate-900 mt-4">
              {[
                { label: "FAN-A", status: ahu02.fanA },
                { label: "FAN-B", status: ahu02.fanB },
                { label: "CU-A", status: ahu02.cuA },
                { label: "CU-B", status: ahu02.cuB },
                { label: "HEATER", status: ahu02.heaterRunning }
              ].map((ind, iIdx) => (
                <div key={iIdx} className="flex flex-col items-center p-1 bg-slate-50 dark:bg-slate-900/50 rounded border border-slate-100 dark:border-slate-900">
                  <span className="text-[7.5px] font-bold text-slate-400 uppercase truncate w-full text-center">{ind.label}</span>
                  <span className={`w-2 h-2 rounded-full mt-1.5 ${ind.status ? "bg-emerald-500 animate-pulse" : "bg-slate-400 dark:bg-slate-600"}`} />
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Ref. Retention Room (AHU-03) - LIVE FROM API 3 */}
        <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col transition hover:shadow-md">
          <div className="p-3.5 bg-slate-50 dark:bg-slate-900/60 border-b border-[#acd3ff]/30 dark:border-slate-800/40 flex items-center justify-between">
            <div>
              <span className="text-[9px] text-[#47729f] dark:text-slate-500 font-extrabold block">AHU-03 · RETENTION</span>
              <h4 className="text-xs font-bold text-[#002b5c] dark:text-slate-200 uppercase tracking-wide">REF. RETENTION ROOM</h4>
            </div>
            <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold border uppercase tracking-wider ${ahu03.connected ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20" : "bg-rose-500/10 text-rose-500 border-rose-500/20"}`}>
              {ahu03.connected ? "ONLINE" : "OFFLINE"}
            </span>
          </div>
          <div className="p-4 flex-grow flex flex-col justify-between flex-1">
            <div className="space-y-4">
              <div className="text-[10px] text-slate-400 font-bold font-mono">Target: Max 30°C · 2 Sensor Points</div>
              <div className="grid grid-cols-2 gap-3">
                <div className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[9px] text-slate-500 uppercase font-semibold">ROOM TEMP 3A</span>
                  <span className="text-lg font-extrabold text-[#002b5c] dark:text-slate-200 mt-1 font-mono">{formatVal(ahu03.temp1, " °C")}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[9px] text-slate-500 uppercase font-semibold">ROOM TEMP 3B</span>
                  <span className="text-lg font-extrabold text-[#002b5c] dark:text-slate-200 mt-1 font-mono">{formatVal(ahu03.temp2, " °C")}</span>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-900 mt-4">
              <div className="flex flex-col items-center p-1.5 bg-slate-50 dark:bg-slate-900/50 rounded border border-slate-100 dark:border-slate-900">
                <span className="text-[8px] font-bold text-slate-400 uppercase">PLC SENSOR</span>
                <span className={`text-[10px] font-bold mt-1 ${ahu03.temp1 !== null ? "text-emerald-500" : "text-slate-400"}`}>
                  {ahu03.temp1 !== null ? "ACTIVE" : "NO DATA"}
                </span>
              </div>
              <div className="flex flex-col items-center p-1.5 bg-slate-50 dark:bg-slate-900/50 rounded border border-slate-100 dark:border-slate-900">
                <span className="text-[8px] font-bold text-slate-400 uppercase">CONNECTION</span>
                <span className={`text-[10px] font-bold mt-1 ${ahu03.connected ? "text-emerald-500" : "text-rose-500"}`}>
                  {ahu03.connected ? "CONNECTED" : "DISCONNECTED"}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Central Utility & Return Air Loop */}
        <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col transition hover:shadow-md">
          <div className="p-3.5 bg-slate-50 dark:bg-slate-900/60 border-b border-[#acd3ff]/30 dark:border-slate-800/40 flex items-center justify-between">
            <div>
              <span className="text-[9px] text-[#47729f] dark:text-slate-500 font-extrabold block">UTILITY LOOP & RETURN AIR</span>
              <h4 className="text-xs font-bold text-[#002b5c] dark:text-slate-200 uppercase tracking-wide">CENTRAL UTILITY</h4>
            </div>
            <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold border uppercase tracking-wider ${utility.connected ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20" : "bg-rose-500/10 text-rose-500 border-rose-500/20"}`}>
              {utility.connected ? "ONLINE" : "OFFLINE"}
            </span>
          </div>
          <div className="p-4 flex-grow flex flex-col justify-between flex-1">
            <div className="space-y-4">
              <div className="text-[10px] text-slate-400 font-bold font-mono">Return Air & Humidity Loop</div>
              <div className="grid grid-cols-2 gap-3">
                <div className="p-2 bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[8px] text-slate-500 uppercase font-semibold">AHU-01 RETURN T</span>
                  <span className="text-sm font-extrabold text-[#002b5c] dark:text-slate-200 mt-0.5 font-mono">{formatVal(ahu01.rat, " °C")}</span>
                </div>
                <div className="p-2 bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[8px] text-slate-500 uppercase font-semibold">AHU-01 RETURN RH</span>
                  <span className="text-sm font-extrabold text-[#002b5c] dark:text-slate-200 mt-0.5 font-mono">{formatVal(ahu01.rah, " %")}</span>
                </div>
                <div className="p-2 bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[8px] text-slate-500 uppercase font-semibold">AHU-02 RETURN T</span>
                  <span className="text-sm font-extrabold text-[#002b5c] dark:text-slate-200 mt-0.5 font-mono">{formatVal(ahu02.rat, " °C")}</span>
                </div>
                <div className="p-2 bg-[#f8fafc] dark:bg-slate-900/40 border border-slate-100 dark:border-slate-900 flex flex-col">
                  <span className="text-[8px] text-slate-500 uppercase font-semibold">AHU-02 RETURN RH</span>
                  <span className="text-sm font-extrabold text-[#002b5c] dark:text-slate-200 mt-0.5 font-mono">{formatVal(ahu02.rah, " %")}</span>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-900 mt-4">
              <div className="flex flex-col items-center p-1.5 bg-slate-50 dark:bg-slate-900/50 rounded border border-slate-100 dark:border-slate-900">
                <span className="text-[8px] font-bold text-slate-400 uppercase">HUMI PUMP</span>
                <span className={`text-[10px] font-bold mt-1 ${utility.humiPump ? "text-emerald-500" : "text-slate-400"}`}>
                  {utility.humiPump ? "RUNNING" : "STOPPED"}
                </span>
              </div>
              <div className="flex flex-col items-center p-1.5 bg-slate-50 dark:bg-slate-900/50 rounded border border-slate-100 dark:border-slate-900">
                <span className="text-[8px] font-bold text-slate-400 uppercase">LOOP STATUS</span>
                <span className="text-[10px] font-bold mt-1 text-emerald-500">
                  ACTIVE
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Real HVAC Equipment & Telemetry Matrix */}
      <div className="bg-white dark:bg-slate-950 border border-[#acd3ff] dark:border-slate-800 rounded-xl p-5 shadow-sm">
        <h4 className="text-sm font-extrabold text-[#002b5c] dark:text-slate-100 mb-4 border-b border-[#acd3ff]/30 pb-2 uppercase tracking-wide flex justify-between items-center">
          <span>HVAC Equipment & Telemetry Matrix</span>
          <span className="text-[9px] text-emerald-600 dark:text-emerald-400 font-mono font-bold">100% LIVE API DATA</span>
        </h4>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800/50 text-[10px] uppercase tracking-wider text-[#47729f] dark:text-slate-500 font-bold">
                <th className="pb-3 px-3">Unit / Machine</th>
                <th className="pb-3 px-3">Area / Room</th>
                <th className="pb-3 px-3">Status</th>
                <th className="pb-3 px-3 text-right">Fan Speed (RPM)</th>
                <th className="pb-3 px-3 text-right">Fan Current (A)</th>
                <th className="pb-3 px-3 text-right">Fan Cap (%)</th>
                <th className="pb-3 px-3 text-right">Heater Cap (%)</th>
                <th className="pb-3 px-3 text-center">Connection</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-900 font-medium text-[#002b5c] dark:text-slate-300">
              <tr className="hover:bg-slate-50/50 dark:hover:bg-slate-900/20 transition-colors">
                <td className="py-2.5 px-3 font-bold">AHU-01</td>
                <td className="py-2.5 px-3">Accelerated Stability</td>
                <td className="py-2.5 px-3">
                  <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-bold ${ahu01.fanRunning ? "bg-emerald-500/15 text-emerald-500" : "bg-slate-500/15 text-slate-500"}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${ahu01.fanRunning ? "bg-emerald-500 animate-pulse" : "bg-slate-500"}`} />
                    {ahu01.fanRunning ? "RUNNING" : "STOPPED"}
                  </span>
                </td>
                <td className="py-2.5 px-3 text-right font-mono">{formatVal(ahu01.fanSpd, "", 0)}</td>
                <td className="py-2.5 px-3 text-right font-mono">{formatVal(ahu01.fanCur, "", 2)}</td>
                <td className="py-2.5 px-3 text-right font-mono">{formatVal(ahu01.fanCap, "%", 0)}</td>
                <td className="py-2.5 px-3 text-right font-mono">{formatVal(ahu01.heaterCap, "%", 0)}</td>
                <td className="py-2.5 px-3 text-center">
                  <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${ahu01.connected ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-rose-500/10 text-rose-600"}`}>
                    {ahu01.connected ? "Connected" : "Disconnected"}
                  </span>
                </td>
              </tr>
              <tr className="hover:bg-slate-50/50 dark:hover:bg-slate-900/20 transition-colors">
                <td className="py-2.5 px-3 font-bold">AHU-02</td>
                <td className="py-2.5 px-3">Longterm Stability</td>
                <td className="py-2.5 px-3">
                  <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-bold ${(ahu02.fanA || ahu02.fanB) ? "bg-emerald-500/15 text-emerald-500" : "bg-slate-500/15 text-slate-500"}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${(ahu02.fanA || ahu02.fanB) ? "bg-emerald-500 animate-pulse" : "bg-slate-500"}`} />
                    {(ahu02.fanA || ahu02.fanB) ? "RUNNING" : "STOPPED"}
                  </span>
                </td>
                <td className="py-2.5 px-3 text-right font-mono">{formatVal(ahu02.fanBSpd ?? ahu02.fanASpd, "", 0)}</td>
                <td className="py-2.5 px-3 text-right font-mono">{formatVal(ahu02.fanBCur, "", 2)}</td>
                <td className="py-2.5 px-3 text-right font-mono">{formatVal(ahu02.fanCap, "%", 0)}</td>
                <td className="py-2.5 px-3 text-right font-mono">{formatVal(ahu02.heaterCap, "%", 0)}</td>
                <td className="py-2.5 px-3 text-center">
                  <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${ahu02.connected ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-rose-500/10 text-rose-600"}`}>
                    {ahu02.connected ? "Connected" : "Disconnected"}
                  </span>
                </td>
              </tr>
              <tr className="hover:bg-slate-50/50 dark:hover:bg-slate-900/20 transition-colors">
                <td className="py-2.5 px-3 font-bold">AHU-03</td>
                <td className="py-2.5 px-3">Ref. Retention Room</td>
                <td className="py-2.5 px-3">
                  <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-bold ${(ahu03.connected && ahu03.temp1 !== null) ? "bg-emerald-500/15 text-emerald-500" : "bg-slate-500/15 text-slate-500"}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${(ahu03.connected && ahu03.temp1 !== null) ? "bg-emerald-500 animate-pulse" : "bg-slate-500"}`} />
                    {(ahu03.connected && ahu03.temp1 !== null) ? "RUNNING" : "STOPPED"}
                  </span>
                </td>
                <td className="py-2.5 px-3 text-right font-mono text-slate-400">—</td>
                <td className="py-2.5 px-3 text-right font-mono text-slate-400">—</td>
                <td className="py-2.5 px-3 text-right font-mono text-slate-400">—</td>
                <td className="py-2.5 px-3 text-right font-mono text-slate-400">—</td>
                <td className="py-2.5 px-3 text-center">
                  <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${ahu03.connected ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-rose-500/10 text-rose-600"}`}>
                    {ahu03.connected ? "Connected" : "Disconnected"}
                  </span>
                </td>
              </tr>
              <tr className="hover:bg-slate-50/50 dark:hover:bg-slate-900/20 transition-colors">
                <td className="py-2.5 px-3 font-bold">Utility</td>
                <td className="py-2.5 px-3">Central Utility Loop</td>
                <td className="py-2.5 px-3">
                  <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-bold ${utility.humiPump ? "bg-emerald-500/15 text-emerald-500" : "bg-slate-500/15 text-slate-500"}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${utility.humiPump ? "bg-emerald-500 animate-pulse" : "bg-slate-500"}`} />
                    {utility.humiPump ? "RUNNING" : "STOPPED"}
                  </span>
                </td>
                <td className="py-2.5 px-3 text-right font-mono text-slate-400">—</td>
                <td className="py-2.5 px-3 text-right font-mono text-slate-400">—</td>
                <td className="py-2.5 px-3 text-right font-mono text-slate-400">—</td>
                <td className="py-2.5 px-3 text-right font-mono text-slate-400">—</td>
                <td className="py-2.5 px-3 text-center">
                  <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${utility.connected ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-rose-500/10 text-rose-600"}`}>
                    {utility.connected ? "Connected" : "Disconnected"}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
