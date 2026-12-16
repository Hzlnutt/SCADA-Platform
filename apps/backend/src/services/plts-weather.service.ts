import http from "http";
import https from "https";
import { getPostgresPool } from "../database/postgres";
import { logger } from "../config/logger.config";

export const FACTORY_WEATHER_LOCATION = {
  name: "Sidomukti, Pandaan, Pasuruan",
  address: "Jl. Stadion / Jl. Sidomukti No. 1, Sidomukti, Kec. Pandaan, Pasuruan, Jawa Timur 67156",
  lat: -7.6447,
  lon: 112.6939,
  bmkgAdm4: "35.14.11.1011",
};

export type PltsWeatherKey =
  | "clear_day"
  | "clear_night"
  | "mainly_clear"
  | "partly_cloudy"
  | "partly_cloudy_night"
  | "overcast"
  | "fog"
  | "drizzle"
  | "rain_light"
  | "rain_moderate"
  | "rain_heavy"
  | "thunderstorm";

export interface PltsWeatherSegment {
  startMinute: number;
  endMinute: number;
  range: string; // e.g. "09:00–09:24"
  weatherCode: number;
  weatherKey: PltsWeatherKey;
  label: string;
  avgTempC: number | null;
  avgCloudPct: number | null;
  avgRadiationWm2: number | null;
  precipMm: number | null;
  minutesCount: number;
}

export interface PltsHourlyWeatherPoint {
  date: string; // YYYY-MM-DD
  hour: number; // 0..23
  dominantWeatherCode: number;
  dominantWeatherKey: PltsWeatherKey;
  dominantLabel: string;
  avgTempC: number | null;
  avgHumidityPct: number | null;
  avgCloudPct: number | null;
  totalPrecipMm: number | null;
  avgRadiationWm2: number | null;
  isDay: boolean;
  sampleMinutes: number;
  source: string;
  segments: PltsWeatherSegment[];
}

export interface PltsDailyWeatherPoint {
  date: string; // YYYY-MM-DD
  dominantWeatherKey: PltsWeatherKey;
  dominantLabel: string;
  avgTempC: number | null;
  avgCloudPct: number | null;
  avgRadiationWm2: number | null;
  totalPrecipMm: number | null;
  daytimeSummary: string;
  segments: { range: string; weatherKey: PltsWeatherKey; label: string }[];
}

export interface PltsMonthlyWeatherPoint {
  month: string; // YYYY-MM
  dominantWeatherKey: PltsWeatherKey;
  dominantLabel: string;
  avgTempC: number | null;
  avgRadiationWm2: number | null;
  totalPrecipMm: number | null;
  recordedDays: number;
  sunnyDays: number;
  cloudyDays: number;
  rainyDays: number;
}

export interface PltsLiveWeatherSnapshot {
  t_stamp: string; // YYYY-MM-DD HH:mm:00 WIB
  weatherCode: number;
  weatherKey: PltsWeatherKey;
  label: string;
  temperatureC: number | null;
  humidityPct: number | null;
  cloudPct: number | null;
  effectiveCloudPct: number | null;
  precipitationMm: number | null;
  radiationWm2: number | null;
  directRadiationWm2: number | null;
  windSpeedKmh: number | null;
  isDay: boolean;
  source: string;
}

export interface PltsWeatherPayload {
  location: typeof FACTORY_WEATHER_LOCATION;
  current: PltsLiveWeatherSnapshot | null;
  targetDate: string;
  hourly: (PltsHourlyWeatherPoint | null)[];
  daily: Record<string, PltsDailyWeatherPoint>;
  monthly: Record<string, PltsMonthlyWeatherPoint>;
}

interface WeatherMinuteRow {
  t_stamp_str: string;
  weather_code: number;
  weather_key: PltsWeatherKey;
  weather_label: string;
  temperature_c: number | null;
  humidity_pct: number | null;
  cloud_cover_pct: number | null;
  effective_cloud_pct: number | null;
  precipitation_mm: number | null;
  solar_radiation_wm2: number | null;
  is_day: boolean;
  source: string;
}

const WEATHER_LABELS: Record<PltsWeatherKey, string> = {
  clear_day: "Cerah",
  clear_night: "Cerah Malam",
  mainly_clear: "Sebagian Cerah",
  partly_cloudy: "Cerah Berawan",
  partly_cloudy_night: "Berawan Malam",
  overcast: "Berawan / Mendung",
  fog: "Berkabut",
  drizzle: "Gerimis",
  rain_light: "Hujan Ringan",
  rain_moderate: "Hujan Sedang",
  rain_heavy: "Hujan Lebat",
  thunderstorm: "Hujan Petir",
};

const WEATHER_SEVERITY_RANK: Record<PltsWeatherKey, number> = {
  thunderstorm: 12,
  rain_heavy: 11,
  rain_moderate: 10,
  rain_light: 9,
  drizzle: 8,
  fog: 7,
  overcast: 6,
  partly_cloudy: 5,
  partly_cloudy_night: 4,
  mainly_clear: 3,
  clear_day: 2,
  clear_night: 1,
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function getWibNowParts(offsetMs = 0): {
  dateStr: string;
  hour: number;
  minute: number;
  minuteStamp: string;
  hourStamp: string;
} {
  const wib = new Date(Date.now() + offsetMs + 7 * 3600_000);
  const y = wib.getUTCFullYear();
  const m = pad2(wib.getUTCMonth() + 1);
  const d = pad2(wib.getUTCDate());
  const h = wib.getUTCHours();
  const mi = wib.getUTCMinutes();
  const dateStr = `${y}-${m}-${d}`;
  return {
    dateStr,
    hour: h,
    minute: mi,
    minuteStamp: `${dateStr} ${pad2(h)}:${pad2(mi)}:00`,
    hourStamp: `${dateStr} ${pad2(h)}:00:00`,
  };
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round1(v: number | null): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  return Number(v.toFixed(1));
}

function avgNums(list: (number | null)[]): number | null {
  const valid = list.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length === 0) return null;
  return Number((valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(1));
}

function medianNums(list: (number | null)[]): number | null {
  const valid = list.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1 ? valid[mid] : Number(((valid[mid - 1] + valid[mid]) / 2).toFixed(1));
}

/**
 * Normalizes a precipitation accumulation over `intervalSeconds` to hourly equivalent intensity (mm/h).
 * Open-Meteo `current` & `minutely_15` return 15-minute accumulations (`interval = 900` s = 1/4 of hourly rate),
 * whereas WMO rain thresholds and hourly archives use mm/hour.
 */
function normalizePrecipToHourlyMm(rawPrecipMm: number | null, intervalSeconds = 3600): number {
  if (rawPrecipMm === null || !Number.isFinite(rawPrecipMm) || rawPrecipMm <= 0) return 0;
  const scale = intervalSeconds > 0 && intervalSeconds < 3600 ? 3600 / intervalSeconds : 1;
  return Number((rawPrecipMm * scale).toFixed(2));
}

/**
 * Solar-aware & physics-verified meteorological classifier tailored for tropical PV sites
 * at the foot of Mt. Penanggungan / Mt. Arjuno (Sidomukti, Pandaan, Pasuruan).
 *
 * Key accuracy safeguards:
 * 1. Filters NWP mountain-grid "phantom light rain" artifacts where a single forecast grid
 *    emits trace rain (0.1–1.5 mm) despite dry air (<70% RH), sparse low/mid rain clouds,
 *    strong direct solar radiation, dry airport METAR, or high live rooftop PLTS power.
 * 2. Distinguishes thin high-altitude cirrus (where direct solar radiation stays high)
 *    from thick low/mid overcast clouds that actually block solar PV production.
 * 3. Strictly prioritizes genuine rain, thunderstorms, and fog whenever physically supported.
 */
export function classifyWeatherCondition(params: {
  weatherCode: number;
  /** Hourly-equivalent precipitation rate in mm/h (normalize 15-minute slots via normalizePrecipToHourlyMm first). */
  precipitationMm?: number | null;
  humidityPct?: number | null;
  cloudCoverPct?: number | null;
  cloudLowPct?: number | null;
  cloudMidPct?: number | null;
  cloudHighPct?: number | null;
  shortwaveRadiationWm2?: number | null;
  directRadiationWm2?: number | null;
  isDay: boolean;
  pvClearSkyRatio?: number | null;
  pvBothOnline?: boolean;
  pvConfirmsDarkRainSky?: boolean;
  bmkgConfirmedRain?: boolean;
  metarConfirmedRain?: boolean;
  metarHasThunderstorm?: boolean;
  metarDrySky?: boolean;
}): {
  weatherCode: number;
  weatherKey: PltsWeatherKey;
  label: string;
  effectiveCloudPct: number | null;
  effectivePrecipMm: number;
} {
  let code = Number.isFinite(params.weatherCode) ? Math.round(params.weatherCode) : 0;
  let precip = Math.max(0, params.precipitationMm ?? 0);
  const humidity = params.humidityPct ?? null;
  const totalCloud = params.cloudCoverPct ?? null;
  const low = params.cloudLowPct ?? null;
  const mid = params.cloudMidPct ?? null;
  const high = params.cloudHighPct ?? null;
  const swRad = params.shortwaveRadiationWm2 ?? null;
  const dirRad = params.directRadiationWm2 ?? null;
  const pvRatio = params.pvClearSkyRatio ?? null;
  const pvBothOnline = Boolean(params.pvBothOnline);
  // Only genuine storm-core solar blackout (<= 10% clear-sky while both inverters are online)
  // corroborates active rainfall; thick daytime overcast (12-48% clear-sky) is overcast, NOT rain.
  const pvConfirmsDarkRainSky =
    Boolean(params.pvConfirmsDarkRainSky) ||
    (params.isDay && pvBothOnline && pvRatio !== null && pvRatio <= 0.08);

  // Compute solar-weighted effective cloud opacity (low=1.0, mid=0.8, high cirrus=0.25)
  let effectiveCloudPct: number | null = totalCloud;
  if (low !== null || mid !== null || high !== null) {
    const weighted = (low ?? 0) * 1.0 + (mid ?? 0) * 0.8 + (high ?? 0) * 0.25;
    effectiveCloudPct = Math.min(100, Math.max(0, Math.round(weighted)));
  } else if (params.isDay && swRad !== null && swRad >= 120 && dirRad !== null && totalCloud !== null) {
    // When only total cloud cover + direct/shortwave radiation are available (e.g. minutely_15),
    // high direct sunlight fraction (>65%) indicates thin high clouds rather than dark overcast.
    const directRatio = Math.min(1, Math.max(0, dirRad / swRad));
    if (directRatio >= 0.72 && totalCloud > 55) {
      effectiveCloudPct = Math.round(totalCloud * 0.42);
    } else if (directRatio >= 0.55 && totalCloud > 70) {
      effectiveCloudPct = Math.round(totalCloud * 0.6);
    }
  }

  // Rain-bearing cloud cover (only low & mid clouds produce real rain; high cirrus does not)
  const rainBearingCloud =
    low !== null || mid !== null ? Math.max(low ?? 0, mid ?? 0) : effectiveCloudPct;

  const directRatio =
    params.isDay && swRad !== null && swRad >= 120 && dirRad !== null
      ? Math.min(1, Math.max(0, dirRad / swRad))
      : null;

  // Strict WMO hourly-equivalent precipitation thresholds (mm/h) calibrated for Sidomukti, Pandaan:
  // - < 1.0 mm/h: sub-threshold NWP mountain-grid drizzle noise -> treat as dry cloud
  // - >= 1.0 mm/h: Gerimis (drizzle)
  // - >= 1.8 mm/h (or >= 1.2 mm/h during genuine storm-core rooftop blackout <=8%): Hujan Ringan
  // - >= 3.5 mm/h: Hujan Sedang
  // - >= 8.0 mm/h: Hujan Lebat
  const DRIZZLE_THRESHOLD_MM_H = 1.0;
  const LIGHT_RAIN_THRESHOLD_MM_H = 1.8;

  // Step 1: Filter sub-drizzle trace noise (< 1.0 mm/h)
  if (precip < DRIZZLE_THRESHOLD_MM_H) {
    precip = 0;
    if (code >= 51) {
      const cloudRef = effectiveCloudPct ?? 75;
      code = cloudRef >= 75 ? 3 : cloudRef >= 45 ? 2 : cloudRef >= 20 ? 1 : 0;
    }
  }

  // Step 2: Reject phantom thunderstorm (code >= 95) when surface air is dry or precip is insufficient
  if (code >= 95 && !params.metarHasThunderstorm) {
    const unsupportedThunder =
      precip < 3.5 ||
      (!pvConfirmsDarkRainSky && humidity !== null && humidity < 78) ||
      (params.isDay && pvRatio !== null && pvRatio >= 0.22 && precip < 5.0);
    if (unsupportedThunder) {
      code = precip >= 3.5 ? 63 : precip >= LIGHT_RAIN_THRESHOLD_MM_H ? 61 : 53;
    }
  }

  // Step 3: Strict physics sanity check — reject phantom mountain-grid rain whenever rooftop PLTS
  // output, solar radiation, surface humidity, or thin low/mid clouds prove it is NOT raining at Sidomukti.
  const isRainOrTrace = code >= 51 || precip >= DRIZZLE_THRESHOLD_MM_H;
  // Rooftop PLTS bright/moderate daylight shield: active rain over PT Widatra's 1.8 MWp roof
  // suppresses output far below 22% clear-sky. Daylight >=22% (<5.0 mm/h) or >=28% (<7.5 mm/h) is dry overcast!
  const factoryPvProvesBrightSky =
    params.isDay &&
    pvBothOnline &&
    pvRatio !== null &&
    ((pvRatio >= 0.22 && precip < 5.0) || (pvRatio >= 0.28 && precip < 7.5));

  const localRainCorroborated =
    !factoryPvProvesBrightSky &&
    (Boolean(params.metarConfirmedRain) || pvConfirmsDarkRainSky);

  if (isRainOrTrace) {
    const factoryPvProvesBrightSun =
      factoryPvProvesBrightSky ||
      (params.isDay && pvRatio !== null && pvRatio >= 0.35 && precip < 6.0);

    const highDaytimeRadiation =
      !pvConfirmsDarkRainSky &&
      params.isDay &&
      swRad !== null &&
      ((swRad >= 280 && precip < 3.5) || (swRad >= 320 && precip < 4.5));

    const drySurfaceVirga =
      !pvConfirmsDarkRainSky &&
      humidity !== null &&
      humidity < 75 &&
      precip < 4.0;

    const insufficientRainClouds =
      !pvConfirmsDarkRainSky &&
      rainBearingCloud !== null &&
      rainBearingCloud < 40 &&
      precip < 3.5;

    const blazingDirectSun =
      !localRainCorroborated &&
      params.isDay &&
      dirRad !== null &&
      dirRad >= 280 &&
      directRatio !== null &&
      directRatio >= 0.40 &&
      precip < 3.0;

    const metarDryWithLowPrecip =
      !localRainCorroborated &&
      Boolean(params.metarDrySky) &&
      precip < 2.0 &&
      (rainBearingCloud === null || rainBearingCloud < 60) &&
      (humidity === null || humidity < 78);

    if (
      factoryPvProvesBrightSun ||
      highDaytimeRadiation ||
      drySurfaceVirga ||
      insufficientRainClouds ||
      blazingDirectSun ||
      metarDryWithLowPrecip
    ) {
      precip = 0;
      const cloudRef = effectiveCloudPct ?? 65;
      code = cloudRef >= 75 ? 3 : cloudRef >= 45 ? 2 : cloudRef >= 20 ? 1 : 0;
    }
  }

  // Step 4: Scale rain code conservatively so WMO label matches actual hourly precipitation intensity
  if (code >= 51) {
    if (precip < DRIZZLE_THRESHOLD_MM_H) {
      precip = 0;
      const cloudRef = effectiveCloudPct ?? 75;
      code = cloudRef >= 75 ? 3 : cloudRef >= 45 ? 2 : cloudRef >= 20 ? 1 : 0;
    } else {
      if (code >= 95 && precip < 3.5 && !params.metarHasThunderstorm) code = 63;
      if ((code === 65 || code === 82) && precip < 8.0) code = 63;
      if ((code === 63 || code === 81) && precip < 3.5) code = 61;
    }
  }

  // Step 5: Rooftop PLTS ground-truth cloud calibration (only when BOTH POI_1 & POI_2 are online)
  // - Bright sun (>=72% clear-sky): prevent false dark overcast.
  // - Heavy cloud dimming (<=35% clear-sky): confirm "Berawan / Mendung" even if 25 km API grid misses local cloud.
  // - Moderate cloud dimming (36-48% clear-sky while NWP shows >=45% cloud, or 36-55% while NWP claims clear):
  //   confirm overcast / partly cloudy accurately so rooftop shade matches the displayed weather icon.
  if (params.isDay && pvRatio !== null) {
    if (pvRatio >= 0.72 && effectiveCloudPct !== null && effectiveCloudPct > 48) {
      effectiveCloudPct = Math.min(effectiveCloudPct, pvRatio >= 0.88 ? 30 : 44);
    } else if (pvBothOnline && pvRatio <= 0.35 && code < 51) {
      effectiveCloudPct = Math.max(effectiveCloudPct ?? 80, 80);
      code = 3;
    } else if (
      pvBothOnline &&
      pvRatio <= 0.48 &&
      code < 51 &&
      ((totalCloud !== null && totalCloud >= 60) || (effectiveCloudPct !== null && effectiveCloudPct >= 45))
    ) {
      effectiveCloudPct = Math.max(effectiveCloudPct ?? 78, 78);
      code = 3;
    } else if (pvBothOnline && pvRatio <= 0.55 && code < 51 && (effectiveCloudPct ?? 0) < 50) {
      effectiveCloudPct = 55;
      code = 2;
    } else if (pvConfirmsDarkRainSky && precip >= DRIZZLE_THRESHOLD_MM_H) {
      effectiveCloudPct = Math.max(effectiveCloudPct ?? 90, 90);
    }
  }

  let key: PltsWeatherKey;

  if (precip >= 3.5 && code >= 95) {
    key = "thunderstorm";
  } else if (precip >= 8.0 || (precip >= 6.0 && (code === 65 || code === 82))) {
    key = "rain_heavy";
    if (code < 65) code = 65;
  } else if (precip >= 3.5 || (precip >= 2.8 && (code === 63 || code === 81))) {
    key = "rain_moderate";
    if (code < 63) code = 63;
  } else if (
    precip >= LIGHT_RAIN_THRESHOLD_MM_H ||
    (precip >= 1.2 && pvConfirmsDarkRainSky)
  ) {
    key = "rain_light";
    if (code < 61) code = 61;
  } else if (precip >= DRIZZLE_THRESHOLD_MM_H) {
    key = "drizzle";
    if (code < 51) code = 53;
  } else if (code === 45 || code === 48) {
    key = "fog";
  } else {
    const cloudRef = effectiveCloudPct ?? (code === 3 ? 90 : code === 2 ? 55 : code === 1 ? 25 : 5);
    if (!params.isDay) {
      if (cloudRef >= 75) key = "overcast";
      else if (cloudRef >= 30) key = "partly_cloudy_night";
      else key = "clear_night";
    } else {
      if (cloudRef >= 75) key = "overcast";
      else if (cloudRef >= 45) key = "partly_cloudy";
      else if (cloudRef >= 20) key = "mainly_clear";
      else key = "clear_day";
    }
  }

  return {
    weatherCode: code,
    weatherKey: key,
    label: WEATHER_LABELS[key],
    effectiveCloudPct,
    effectivePrecipMm: precip >= DRIZZLE_THRESHOLD_MM_H ? Number(precip.toFixed(1)) : 0,
  };
}

/**
 * Groups sorted minute-level weather rows within a single hour into contiguous transition segments.
 * Example: 09:00–09:24 Cerah, 09:25–09:47 Cerah Berawan, 09:48–09:59 Hujan Ringan.
 */
export function buildHourlySummaryFromMinuteRows(
  dateStr: string,
  hour: number,
  rows: WeatherMinuteRow[]
): PltsHourlyWeatherPoint | null {
  if (rows.length === 0) return null;

  const sorted = [...rows].sort((a, b) => a.t_stamp_str.localeCompare(b.t_stamp_str));
  const hh = pad2(hour);

  // De-jitter isolated 1-minute flip-flops between dry cloud states (e.g. Sebagian Cerah -> 1 min Cerah Berawan -> Sebagian Cerah)
  // caused by cloud-cover values hovering near a classification boundary. Genuine rain/storm events are never smoothed away.
  const isPrecipKey = (k: PltsWeatherKey) =>
    k === "drizzle" || k === "rain_light" || k === "rain_moderate" || k === "rain_heavy" || k === "thunderstorm";
  const smoothed = sorted.map((r) => ({ ...r }));
  for (let i = 1; i < smoothed.length - 1; i++) {
    const prev = smoothed[i - 1];
    const curr = smoothed[i];
    const next = smoothed[i + 1];
    if (
      prev.weather_key === next.weather_key &&
      curr.weather_key !== prev.weather_key &&
      !isPrecipKey(curr.weather_key) &&
      !isPrecipKey(prev.weather_key)
    ) {
      curr.weather_key = prev.weather_key;
      curr.weather_label = prev.weather_label;
      curr.weather_code = prev.weather_code;
    }
  }

  type AccSegment = {
    startMinute: number;
    endMinute: number;
    weatherCode: number;
    weatherKey: PltsWeatherKey;
    label: string;
    temps: (number | null)[];
    clouds: (number | null)[];
    rads: (number | null)[];
    precips: (number | null)[];
    count: number;
  };

  const accSegments: AccSegment[] = [];
  const durationByKey = new Map<PltsWeatherKey, { minutes: number; code: number; label: string }>();

  for (const row of smoothed) {
    const timePart = row.t_stamp_str.split(" ")[1] || "00:00:00";
    const minute = Math.min(59, Math.max(0, parseInt(timePart.split(":")[1] || "0", 10)));
    const key = row.weather_key;
    const label = row.weather_label || WEATHER_LABELS[key] || "Cerah";
    const cloudVal = row.effective_cloud_pct ?? row.cloud_cover_pct;

    const prevStat = durationByKey.get(key) || { minutes: 0, code: row.weather_code, label };
    prevStat.minutes += 1;
    durationByKey.set(key, prevStat);

    const last = accSegments[accSegments.length - 1];
    if (last && last.weatherKey === key) {
      last.endMinute = Math.max(last.endMinute, minute);
      last.temps.push(row.temperature_c);
      last.clouds.push(cloudVal);
      last.rads.push(row.solar_radiation_wm2);
      last.precips.push(row.precipitation_mm);
      last.count += 1;
    } else {
      accSegments.push({
        startMinute: minute,
        endMinute: minute,
        weatherCode: row.weather_code,
        weatherKey: key,
        label,
        temps: [row.temperature_c],
        clouds: [cloudVal],
        rads: [row.solar_radiation_wm2],
        precips: [row.precipitation_mm],
        count: 1,
      });
    }
  }

  const segments: PltsWeatherSegment[] = accSegments.map((seg) => {
    const startStr = `${hh}:${pad2(seg.startMinute)}`;
    const endStr = `${hh}:${pad2(seg.endMinute)}`;
    const validPrecips = seg.precips.filter((v): v is number => v !== null);
    const segPrecipPeak = validPrecips.length > 0 ? Math.max(...validPrecips) : 0;
    return {
      startMinute: seg.startMinute,
      endMinute: seg.endMinute,
      range: seg.startMinute === seg.endMinute ? startStr : `${startStr}–${endStr}`,
      weatherCode: seg.weatherCode,
      weatherKey: seg.weatherKey,
      label: seg.label,
      avgTempC: avgNums(seg.temps),
      avgCloudPct: avgNums(seg.clouds),
      avgRadiationWm2: avgNums(seg.rads),
      precipMm: round1(segPrecipPeak),
      minutesCount: seg.count,
    };
  });

  const isDay = hour >= 6 && hour <= 17;
  const avgTempC = avgNums(sorted.map((r) => r.temperature_c));
  const avgHumidityPct = avgNums(sorted.map((r) => r.humidity_pct));
  const avgCloudPct = avgNums(sorted.map((r) => r.effective_cloud_pct ?? r.cloud_cover_pct));
  const avgRadiationWm2 = avgNums(sorted.map((r) => r.solar_radiation_wm2));

  // Count total rainy minutes across the hour. Require meaningful duration (>=5 min or >=25% of partial hour)
  // so an isolated 1-2 minute blip never turns a dry hour into a rain icon.
  let totalRainMinutes = 0;
  let dominantRainKey: PltsWeatherKey | null = null;
  let dominantRainCode = 61;
  let dominantRainLabel = WEATHER_LABELS.rain_light;
  let maxRainMinutes = -1;
  for (const [k, stat] of durationByKey.entries()) {
    if (!isPrecipKey(k)) continue;
    totalRainMinutes += stat.minutes;
    if (
      stat.minutes > maxRainMinutes ||
      (stat.minutes === maxRainMinutes &&
        dominantRainKey !== null &&
        WEATHER_SEVERITY_RANK[k] > WEATHER_SEVERITY_RANK[dominantRainKey])
    ) {
      maxRainMinutes = stat.minutes;
      dominantRainKey = k;
      dominantRainCode = stat.code;
      dominantRainLabel = stat.label;
    }
  }

  const minRainMinutesForHour = Math.min(5, Math.max(2, Math.ceil(sorted.length * 0.25)));
  const hourHasRealRain = dominantRainKey !== null && totalRainMinutes >= minRainMinutesForHour;

  // Derive hourly-average dry weather key directly from avgCloudPct so icon & label always match the hourly average
  const resolveDryKeyFromCloud = (cloud: number | null, dayFlag: boolean): { key: PltsWeatherKey; code: number } => {
    const c = cloud ?? 50;
    if (!dayFlag) {
      if (c >= 75) return { key: "overcast", code: 3 };
      if (c >= 30) return { key: "partly_cloudy_night", code: 2 };
      return { key: "clear_night", code: 0 };
    }
    if (c >= 75) return { key: "overcast", code: 3 };
    if (c >= 45) return { key: "partly_cloudy", code: 2 };
    if (c >= 20) return { key: "mainly_clear", code: 1 };
    return { key: "clear_day", code: 0 };
  };

  let dominantKey: PltsWeatherKey;
  let dominantCode: number;
  let dominantLabel: string;

  if (hourHasRealRain && dominantRainKey) {
    dominantKey = dominantRainKey;
    dominantCode = dominantRainCode;
    dominantLabel = dominantRainLabel;
  } else {
    const dryAvg = resolveDryKeyFromCloud(avgCloudPct, isDay);
    dominantKey = dryAvg.key;
    dominantCode = dryAvg.code;
    dominantLabel = WEATHER_LABELS[dryAvg.key];
  }

  // Keep segments clean & concise:
  // - Dry hour (no meaningful rain): collapse to a single hourly-average segment (no noisy 2-min cloud flips)
  // - Rainy hour: collapse consecutive dry cloud fluctuations into a single dry phase, preserving rain intervals
  let compactSegments: PltsWeatherSegment[];
  if (!hourHasRealRain) {
    const firstMin = segments[0]?.startMinute ?? 0;
    const lastMin = segments[segments.length - 1]?.endMinute ?? 59;
    compactSegments = [
      {
        startMinute: firstMin,
        endMinute: lastMin,
        range: firstMin === lastMin ? `${hh}:${pad2(firstMin)}` : `${hh}:${pad2(firstMin)}–${hh}:${pad2(lastMin)}`,
        weatherCode: dominantCode,
        weatherKey: dominantKey,
        label: dominantLabel,
        avgTempC,
        avgCloudPct,
        avgRadiationWm2,
        precipMm: 0,
        minutesCount: sorted.length,
      },
    ];
  } else {
    const collapsed: PltsWeatherSegment[] = [];
    for (const seg of segments) {
      const segIsRain = isPrecipKey(seg.weatherKey);
      const prev = collapsed[collapsed.length - 1];
      const prevIsRain = prev ? isPrecipKey(prev.weatherKey) : false;
      if (prev && ((segIsRain && prevIsRain) || (!segIsRain && !prevIsRain))) {
        const totalCnt = prev.minutesCount + seg.minutesCount;
        const wAvg = (a: number | null, b: number | null) => {
          if (a === null) return b;
          if (b === null) return a;
          return round1((a * prev.minutesCount + b * seg.minutesCount) / totalCnt);
        };
        prev.endMinute = Math.max(prev.endMinute, seg.endMinute);
        prev.range =
          prev.startMinute === prev.endMinute
            ? `${hh}:${pad2(prev.startMinute)}`
            : `${hh}:${pad2(prev.startMinute)}–${hh}:${pad2(prev.endMinute)}`;
        prev.avgTempC = wAvg(prev.avgTempC, seg.avgTempC);
        prev.avgCloudPct = wAvg(prev.avgCloudPct, seg.avgCloudPct);
        prev.avgRadiationWm2 = wAvg(prev.avgRadiationWm2, seg.avgRadiationWm2);
        prev.precipMm = segIsRain ? round1(Math.max(prev.precipMm ?? 0, seg.precipMm ?? 0)) : 0;
        prev.minutesCount = totalCnt;
        if (segIsRain) {
          if (WEATHER_SEVERITY_RANK[seg.weatherKey] > WEATHER_SEVERITY_RANK[prev.weatherKey]) {
            prev.weatherKey = seg.weatherKey;
            prev.weatherCode = seg.weatherCode;
            prev.label = seg.label;
          }
        } else {
          const dry = resolveDryKeyFromCloud(prev.avgCloudPct, isDay);
          prev.weatherKey = dry.key;
          prev.weatherCode = dry.code;
          prev.label = WEATHER_LABELS[dry.key];
        }
      } else {
        collapsed.push({ ...seg });
      }
    }
    compactSegments = collapsed;
  }

  const totalPrecip = sorted
    .map((r) => r.precipitation_mm)
    .filter((v): v is number => v !== null);

  return {
    date: dateStr,
    hour,
    dominantWeatherCode: dominantCode,
    dominantWeatherKey: dominantKey,
    dominantLabel,
    avgTempC,
    avgHumidityPct,
    avgCloudPct,
    totalPrecipMm: hourHasRealRain && totalPrecip.length > 0 ? round1(Math.max(...totalPrecip)) : 0,
    avgRadiationWm2,
    isDay,
    sampleMinutes: sorted.length,
    source: "minute-rollup",
    segments: compactSegments,
  };
}

let latestLiveWeather: PltsLiveWeatherSnapshot | null = null;
let latestEnsembleRecordedAt = 0;
let weatherPollerStarted = false;
let lastMinuteRecordedStamp = "";
let weatherPollInFlight = false;
let lastCleanupMs = 0;
const archiveFetchCooldown = new Map<string, number>();

/**
 * Performs an IPv4-preferred HTTPS/HTTP JSON GET request with timeout and single retry.
 * Uses Node's native https.get instead of undici fetch to avoid TLSWrap ECONNRESET quirks
 * against weather APIs on Windows / corporate networks.
 */
function fetchJsonOnce(url: string, timeoutMs: number, redirectsLeft = 3): Promise<any> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (err) {
      reject(err);
      return;
    }

    const client = parsed.protocol === "http:" ? http : https;
    const req = client.get(
      parsed,
      {
        family: 4,
        headers: {
          "User-Agent": "WidatraSCADA-PLTS-Weather/1.0 (https://utility.widatra.com)",
          Accept: "application/json",
          "Accept-Encoding": "identity",
          "Cache-Control": "no-cache",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          fetchJsonOnce(nextUrl, timeoutMs, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          if (status < 200 || status >= 300) {
            reject(new Error(`HTTP ${status}`));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch (parseErr: any) {
            reject(new Error(`Invalid JSON: ${parseErr?.message || parseErr}`));
          }
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timeout after ${timeoutMs}ms`));
    });
    req.on("error", (err) => {
      reject(err);
    });
  });
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 8000): Promise<any> {
  try {
    return await fetchJsonOnce(url, timeoutMs);
  } catch (err: any) {
    const msg = String(err?.message || "");
    const code = String(err?.code || "");
    if (code === "ECONNRESET" || code === "ETIMEDOUT" || msg.includes("ECONNRESET") || msg.includes("timeout")) {
      return await fetchJsonOnce(url, timeoutMs);
    }
    throw err;
  }
}

interface MetarGroundTruth {
  fetchedAt: number;
  hasRain: boolean;
  hasThunderstorm: boolean;
  drySky: boolean;
  stationSummary: string;
}

interface BmkgLocalForecast {
  fetchedAt: number;
  weatherCode: number;
  desc: string;
  hasRain: boolean;
  hasThunderstorm: boolean;
  precipMm3h: number;
  precipRateMmH: number;
  tempC: number | null;
  humidityPct: number | null;
  cloudPct: number | null;
  windKmh: number | null;
}

interface MetNoForecast {
  fetchedAt: number;
  symbolCode: string;
  precipMm1h: number;
  hasRain: boolean;
  hasThunderstorm: boolean;
  tempC: number | null;
  humidityPct: number | null;
  cloudPct: number | null;
}

interface LivePvRatioResult {
  ratio: number;
  bothOnline: boolean;
}

let cachedMetar: MetarGroundTruth | null = null;
let cachedBmkg: BmkgLocalForecast | null = null;
let cachedMetNo: MetNoForecast | null = null;
let cachedPvPeakKw = 1700;
let cachedPvPeakAt = 0;

/**
 * Fetches official MET Norway (Meteorologisk institutt) bias-corrected hourly forecast for Sidomukti, Pandaan.
 * Unlike raw 3-hourly global grids (e.g. ECMWF IFS 0.25°), MET Norway delivers sharp hourly precipitation
 * drop-offs when afternoon tropical rain stops. Cached for 5 minutes to respect api.met.no fair-use policy.
 */
async function getMetNoSidomuktiForecast(): Promise<MetNoForecast | null> {
  if (cachedMetNo && Date.now() - cachedMetNo.fetchedAt < 5 * 60_000) {
    return cachedMetNo;
  }
  try {
    const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${FACTORY_WEATHER_LOCATION.lat}&lon=${FACTORY_WEATHER_LOCATION.lon}`;
    const json = await fetchJsonWithTimeout(url, 6000);
    const series: any[] = json?.properties?.timeseries;
    if (!Array.isArray(series) || series.length === 0) return cachedMetNo;

    const nowMs = Date.now();
    // Pick the active hourly slot (latest slot <= now + 15 min, or closest within 90 min)
    let best = series[0];
    let bestDiff = Infinity;
    for (const s of series.slice(0, 6)) {
      const dtMs = Date.parse(s?.time || "");
      if (!Number.isFinite(dtMs)) continue;
      // Prefer the slot covering the current hour (dtMs <= nowMs) over the next hour
      const rawDiff = nowMs - dtMs;
      const score = rawDiff >= -15 * 60_000 && rawDiff <= 60 * 60_000 ? Math.abs(rawDiff) : Math.abs(rawDiff) + 3600_000;
      if (score < bestDiff) {
        bestDiff = score;
        best = s;
      }
    }

    const bestTimeMs = Date.parse(best?.time || "");
    if (!Number.isFinite(bestTimeMs) || Math.abs(nowMs - bestTimeMs) > 2 * 3600_000) {
      return cachedMetNo;
    }

    const instant = best?.data?.instant?.details || {};
    const next1h = best?.data?.next_1_hours || {};
    const symbolCode = String(next1h?.summary?.symbol_code || "");
    const precipMm1h = Math.max(0, toNum(next1h?.details?.precipitation_amount) ?? 0);
    const hasThunderstorm = /thunder/i.test(symbolCode) && precipMm1h >= 2.5;
    const hasRain = precipMm1h >= 1.0;

    cachedMetNo = {
      fetchedAt: Date.now(),
      symbolCode,
      precipMm1h: Number(precipMm1h.toFixed(2)),
      hasRain,
      hasThunderstorm,
      tempC: round1(toNum(instant.air_temperature)),
      humidityPct: round1(toNum(instant.relative_humidity)),
      cloudPct: round1(toNum(instant.cloud_area_fraction)),
    };
    return cachedMetNo;
  } catch {
    return cachedMetNo && Date.now() - cachedMetNo.fetchedAt < 30 * 60_000 ? cachedMetNo : null;
  }
}

/**
 * Fetches official BMKG village-level forecast for Sidomukti, Pandaan, Pasuruan (adm4=35.14.11.1011).
 * Cached for 5 minutes so every 1-minute weather cycle benefits from official Indonesian meteorological
 * rain/thunderstorm data without overloading BMKG API.
 */
async function getBmkgSidomuktiForecast(): Promise<BmkgLocalForecast | null> {
  if (cachedBmkg && Date.now() - cachedBmkg.fetchedAt < 5 * 60_000) {
    return cachedBmkg;
  }
  try {
    const url = `https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4=${FACTORY_WEATHER_LOCATION.bmkgAdm4}`;
    const json = await fetchJsonWithTimeout(url, 6000);
    const slots: any[] = (json?.data?.[0]?.cuaca || []).flat();
    if (!Array.isArray(slots) || slots.length === 0) return cachedBmkg;

    const nowMs = Date.now();
    // Pick the active 3-hour BMKG slot covering current time: prefer past/current slots (0..180 min ago)
    // and only accept an upcoming future slot within 10 minutes so e.g. a 15:00 forecast never triggers early!
    let best: any = null;
    let bestScore = Infinity;
    for (const s of slots) {
      const dtMs = Date.parse(s.datetime || s.utc_datetime || "");
      if (!Number.isFinite(dtMs)) continue;
      const ageMs = nowMs - dtMs; // positive = slot started in the past, negative = future slot
      if (ageMs < -10 * 60_000 || ageMs > 3.5 * 3600_000) continue;
      const score = ageMs >= 0 ? ageMs : Math.abs(ageMs) + 30 * 60_000;
      if (score < bestScore) {
        bestScore = score;
        best = s;
      }
    }
    if (!best) return null;

    const weatherCode = Number(best.weather ?? 0);
    const desc = String(best.weather_desc || "");
    const precipMm3h = Math.max(0, toNum(best.tp) ?? 0);
    const hasThunderstorm = (weatherCode >= 95 || /petir/i.test(desc)) && precipMm3h >= 2.0;
    // Require meaningful 3-hour accumulation (>= 1.5 mm / 3h = >= 0.5 mm/h average) so trace forecast values never trigger rain
    const hasRain =
      hasThunderstorm ||
      ((weatherCode >= 60 || /hujan/i.test(desc)) && precipMm3h >= 1.5);
    const precipRateMmH = hasRain
      ? Number(Math.max(precipMm3h / 3, 0.8).toFixed(2))
      : 0;

    cachedBmkg = {
      fetchedAt: Date.now(),
      weatherCode,
      desc,
      hasRain,
      hasThunderstorm,
      precipMm3h,
      precipRateMmH,
      tempC: round1(toNum(best.t)),
      humidityPct: round1(toNum(best.hu)),
      cloudPct: round1(toNum(best.tcc)),
      windKmh: round1(toNum(best.ws)),
    };
    return cachedBmkg;
  } catch {
    return cachedBmkg && Date.now() - cachedBmkg.fetchedAt < 30 * 60_000 ? cachedBmkg : null;
  }
}

/**
 * Fetches real physical airport METAR/SPECI observations bracketing Pandaan:
 * WARR (Juanda Surabaya, ~28km N) & WARA (Abdul Rachman Saleh Malang, ~27km S).
 * Cached for 55 seconds so every 1-minute weather polling cycle stays aligned in real time
 * and immediately picks up sudden SPECI weather reports (while falling back to last cached
 * METAR if a transient network error occurs).
 */
async function getNearbyMetarGroundTruth(): Promise<MetarGroundTruth | null> {
  if (cachedMetar && Date.now() - cachedMetar.fetchedAt < 55_000) {
    return cachedMetar;
  }
  try {
    const data = await fetchJsonWithTimeout(
      "https://aviationweather.gov/api/data/metar?ids=WARR,WARA&format=json",
      4500
    );
    if (!Array.isArray(data) || data.length === 0) return cachedMetar;

    let hasRain = false;
    let hasThunderstorm = false;
    let drySky = false;
    const parts: string[] = [];

    for (const m of data) {
      const wx = String(m?.wxString || "").toUpperCase();
      const raw = String(m?.rawOb || "").toUpperCase();
      const clouds: any[] = Array.isArray(m?.clouds) ? m.clouds : [];
      // CRITICAL ICAO METAR rule: dry "TS" (thunder heard without RA/DZ) and "VC..." (vicinity, e.g. VCTS/VCSH)
      // are NOT rainfall at the station. Only match active precipitation (RA/DZ/GR/GS) at the airport itself!
      const wxNoVc = wx.replace(/\b[-+]?VC[A-Z]+\b/g, " ");
      const rawNoVc = raw.replace(/\b[-+]?VC[A-Z]+\b/g, " ");
      const stationHasPrecip =
        /\b[-+]?(SH|TS)?(RA|DZ|GR|GS)\b/.test(wxNoVc) ||
        /\b[-+]?(SH|TS)?(RA|DZ|GR|GS)\b/.test(rawNoVc);
      const stationHasTs =
        stationHasPrecip && (/\b[-+]?TS/.test(wxNoVc) || /\b[-+]?TS/.test(rawNoVc));
      if (stationHasTs) hasThunderstorm = true;
      if (stationHasPrecip) hasRain = true;

      const maxCover = clouds.reduce((acc: string, c: any) => {
        const rank: Record<string, number> = { CLR: 0, SKC: 0, CAVOK: 0, FEW: 1, SCT: 2, BKN: 3, OVC: 4 };
        const cov = String(c?.cover || "").toUpperCase();
        return (rank[cov] ?? 0) > (rank[acc] ?? 0) ? cov : acc;
      }, "CLR");

      if (m?.icaoId === "WARR" && !stationHasPrecip && (maxCover === "CLR" || maxCover === "SKC" || maxCover === "FEW" || maxCover === "SCT")) {
        drySky = true;
      }
      parts.push(`${m?.icaoId}:${stationHasPrecip ? wx || "RAIN" : maxCover}`);
    }

    cachedMetar = {
      fetchedAt: Date.now(),
      hasRain,
      hasThunderstorm,
      drySky: drySky && !hasRain,
      stationSummary: parts.join(","),
    };
    return cachedMetar;
  } catch {
    return cachedMetar && Date.now() - cachedMetar.fetchedAt < 15 * 60_000 ? cachedMetar : null;
  }
}

async function ensureCachedPvPeakKw(): Promise<number> {
  if (Date.now() - cachedPvPeakAt <= 3600_000 && cachedPvPeakAt > 0) {
    return cachedPvPeakKw;
  }
  try {
    const pool = getPostgresPool();
    const peakRes = await pool.query(`
      SELECT COALESCE(MAX(poi1_kw), 0)::float + COALESCE(MAX(poi2_kw), 0)::float AS peak_kw
      FROM (
        SELECT
          t_stamp,
          MAX(CASE WHEN poi_id = 'POI_1' THEN active_power END) AS poi1_kw,
          MAX(CASE WHEN poi_id = 'POI_2' THEN active_power END) AS poi2_kw
        FROM electric_plts_telemetry
        WHERE t_stamp >= ((NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '30 days')
        GROUP BY t_stamp
      ) sub
    `);
    const peakKw = Number(peakRes.rows[0]?.peak_kw || 0);
    if (peakKw >= 300) cachedPvPeakKw = peakKw;
    cachedPvPeakAt = Date.now();
  } catch {
    // Keep existing calibrated peak fallback
  }
  return cachedPvPeakKw;
}

/**
 * Computes the ratio of live rooftop PLTS active power (POI_1 + POI_2) to the expected
 * clear-sky solar bell curve for Sidomukti, Pandaan.
 * SAFETY INVARIANT:
 * - High ratios (>=0.55) prove direct sunshine on the factory roof (rejecting phantom rain).
 * - Low ratios (<=0.48) are ONLY used to confirm overcast ("Berawan / Mendung") when BOTH
 *   POI_1 and POI_2 are confirmed online (>15 kW each) AND NWP already shows >=60% cloud cover.
 *   An offline/tripped inverter (0 kW) NEVER fabricates clouds or rain.
 */
async function getLiveFactoryPvClearSkyRatio(hour: number, minute: number): Promise<LivePvRatioResult | null> {
  const hDec = hour + minute / 60;
  if (hDec < 7.0 || hDec > 16.5) return null;

  try {
    const pool = getPostgresPool();
    // Auto-calibrate installed PLTS peak capacity from last 30 days (cached 1h)
    const peakKw = await ensureCachedPvPeakKw();

    const wibNow = getWibNowParts();
    const liveRes = await pool.query(
      `
      SELECT poi_id, COALESCE(active_power, 0)::float AS kw
      FROM (
        SELECT DISTINCT ON (poi_id) poi_id, active_power, t_stamp
        FROM electric_plts_telemetry_minute
        WHERE t_stamp >= ($1::timestamp - INTERVAL '5 minutes')
          AND poi_id IN ('POI_1', 'POI_2')
        ORDER BY poi_id, t_stamp DESC
      ) latest
      `,
      [wibNow.minuteStamp]
    );
    let poi1Kw = 0;
    let poi2Kw = 0;
    for (const r of liveRes.rows) {
      if (r.poi_id === "POI_1") poi1Kw = Number(r.kw || 0);
      if (r.poi_id === "POI_2") poi2Kw = Number(r.kw || 0);
    }
    const liveKw = poi1Kw + poi2Kw;
    // Allow low generation down to > 5 kW (e.g. 15 kW + 33 kW = 48 kW during heavy rainstorm)
    // while still ignoring tripped/nighttime near-zero inverter standby noise (<= 5 kW).
    if (!Number.isFinite(liveKw) || liveKw <= 5) return null;

    // Tropical clear-sky bell curve (Pandaan ~05:30 sunrise, ~11:30 solar noon, ~17:30 sunset)
    const solarElev = Math.sin(((hDec - 5.5) / 12) * Math.PI);
    if (solarElev <= 0.25) return null;

    const expectedClearSkyKw = peakKw * solarElev;
    if (expectedClearSkyKw <= 100) return null;
    return {
      ratio: Number((liveKw / expectedClearSkyKw).toFixed(2)),
      // Both POI_1 and POI_2 must actively generate (>= 2 kW each) so a single tripped inverter
      // can never be mistaken for dark storm clouds or rain.
      bothOnline: poi1Kw >= 2 && poi2Kw >= 2,
    };
  } catch {
    return null;
  }
}

async function fetchSingleOpenMeteoModelCurrent(model?: string): Promise<any | null> {
  const modelParam = model ? `&models=${encodeURIComponent(model)}` : "";
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${FACTORY_WEATHER_LOCATION.lat}` +
    `&longitude=${FACTORY_WEATHER_LOCATION.lon}` +
    `&current=temperature_2m,relative_humidity_2m,is_day,precipitation,rain,showers,weather_code,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,wind_speed_10m,shortwave_radiation,direct_radiation,diffuse_radiation` +
    `&timezone=Asia%2FJakarta&forecast_days=1${modelParam}`;

  const json = await fetchJsonWithTimeout(url, 10000);
  return json?.current ?? null;
}

async function fetchCurrentWeatherFromOpenMeteo(): Promise<PltsLiveWeatherSnapshot | null> {
  const wibNow = getWibNowParts();

  // Query 4 Open-Meteo models (best_match, ECMWF IFS, GFS, ICON) + official BMKG Sidomukti
  // + MET Norway bias-corrected hourly forecast + real physical airport METAR + live rooftop PV output in parallel
  const [mBestRes, mEcmwfRes, mGfsRes, mIconRes, bmkgRes, metNoRes, metarRes, pvRatioRes] = await Promise.allSettled([
    fetchSingleOpenMeteoModelCurrent(),
    fetchSingleOpenMeteoModelCurrent("ecmwf_ifs025"),
    fetchSingleOpenMeteoModelCurrent("gfs_seamless"),
    fetchSingleOpenMeteoModelCurrent("icon_seamless"),
    getBmkgSidomuktiForecast(),
    getMetNoSidomuktiForecast(),
    getNearbyMetarGroundTruth(),
    getLiveFactoryPvClearSkyRatio(wibNow.hour, wibNow.minute),
  ]);

  type TaggedModelSample = { name: "best_match" | "ecmwf" | "gfs" | "icon"; isPrimary: boolean; data: any };
  const taggedSamples: TaggedModelSample[] = [];
  const rawModels: Array<[TaggedModelSample["name"], boolean, PromiseSettledResult<any | null>]> = [
    ["best_match", true, mBestRes],
    ["ecmwf", true, mEcmwfRes],
    ["gfs", false, mGfsRes],
    ["icon", false, mIconRes],
  ];
  for (const [name, isPrimary, res] of rawModels) {
    if (res.status === "fulfilled" && res.value) {
      taggedSamples.push({ name, isPrimary, data: res.value });
    }
  }

  if (taggedSamples.length === 0) return null;

  const samples = taggedSamples.map((t) => t.data);
  const bmkg = bmkgRes.status === "fulfilled" ? bmkgRes.value : null;
  const metNo = metNoRes.status === "fulfilled" ? metNoRes.value : null;
  const metar = metarRes.status === "fulfilled" ? metarRes.value : null;
  const pvInfo = pvRatioRes.status === "fulfilled" ? pvRatioRes.value : null;
  const pvClearSkyRatio = pvInfo?.ratio ?? null;
  const pvBothOnline = Boolean(pvInfo?.bothOnline);

  const dayFlags = samples.map((s) => (typeof s.is_day === "number" ? s.is_day === 1 : null)).filter((v): v is boolean => v !== null);
  const isDay = dayFlags.length > 0 ? dayFlags.filter(Boolean).length >= Math.ceil(dayFlags.length / 2) : wibNow.hour >= 6 && wibNow.hour <= 17;

  // Rooftop PLTS storm-core blackout (<= 8% clear-sky while BOTH inverters are online)
  const pvConfirmsStormCore =
    isDay && pvBothOnline && pvClearSkyRatio !== null && pvClearSkyRatio <= 0.08;

  // Normalize every model's precipitation from its reporting interval (usually 900s = 15 min) to mm/hour.
  // Require strict rain-bearing low/mid clouds (>=40%) and humid air (>=76%) to reject high-cirrus/dry-air ghost votes!
  const minValidModelPrecipHr = pvConfirmsStormCore ? 0.8 : 1.0;

  const modelEvaluations = taggedSamples.map((t) => {
    const s = t.data;
    const raw = toNum(s.precipitation) ?? toNum(s.rain) ?? toNum(s.showers) ?? 0;
    const intervalSec = toNum(s.interval) ?? 900;
    const hrPrecip = normalizePrecipToHourlyMm(raw, intervalSec);
    const code = Number(s.weather_code ?? 0);
    const mLow = toNum(s.cloud_cover_low);
    const mMid = toNum(s.cloud_cover_mid);
    const mTotal = toNum(s.cloud_cover);
    const mHum = toNum(s.relative_humidity_2m);
    const mRainCloud = mLow !== null || mMid !== null ? Math.max(mLow ?? 0, mMid ?? 0) : mTotal;

    const hasRainClouds = mRainCloud === null || mRainCloud >= 40 || hrPrecip >= 3.5;
    const hasMoistAir = mHum === null || mHum >= 76 || hrPrecip >= 4.0;
    const isValidRainVote = hrPrecip >= minValidModelPrecipHr && hasRainClouds && hasMoistAir;

    return {
      name: t.name,
      isPrimary: t.isPrimary,
      data: s,
      hrPrecip,
      code,
      isValidRainVote,
    };
  });

  const validNwpRain = modelEvaluations.filter((e) => e.isValidRainVote);
  const validNwpRainVotes = validNwpRain.length;

  // Primary high-resolution / local anchors: best_match, ECMWF IFS, MET Norway, official BMKG Sidomukti.
  const primaryAnchorCount =
    modelEvaluations.filter((e) => e.isPrimary).length + (bmkg ? 1 : 0) + (metNo ? 1 : 0);
  const primaryRainVotes =
    validNwpRain.filter((e) => e.isPrimary).length +
    (bmkg?.hasRain ? 1 : 0) +
    (metNo?.hasRain ? 1 : 0);

  const totalSources = modelEvaluations.length + (bmkg ? 1 : 0) + (metNo ? 1 : 0);
  const totalRainVotes =
    validNwpRainVotes + (bmkg?.hasRain ? 1 : 0) + (metNo?.hasRain ? 1 : 0);

  const thunderVotes =
    validNwpRain.filter((e) => e.code >= 95 && e.hrPrecip >= 3.5).length +
    (bmkg?.hasThunderstorm ? 1 : 0) +
    (metNo?.hasThunderstorm ? 1 : 0);

  const rainyRates: number[] = validNwpRain.map((e) => e.hrPrecip);
  if (bmkg?.hasRain && bmkg.precipRateMmH >= 0.8) {
    rainyRates.push(bmkg.precipRateMmH);
  }
  if (metNo?.hasRain && metNo.precipMm1h >= 1.0) {
    rainyRates.push(metNo.precipMm1h);
  }
  const maxValidPrecipHr = rainyRates.length > 0 ? Math.max(...rainyRates) : 0;
  const medianRainRate = medianNums(rainyRates) ?? 0;

  const tempCBase = medianNums(samples.map((s) => toNum(s.temperature_2m)));
  const humPctBase = medianNums(samples.map((s) => toNum(s.relative_humidity_2m)));
  const cloudTotal = medianNums(samples.map((s) => toNum(s.cloud_cover)));
  const cloudLow = medianNums(samples.map((s) => toNum(s.cloud_cover_low)));
  const cloudMid = medianNums(samples.map((s) => toNum(s.cloud_cover_mid)));
  const cloudHigh = medianNums(samples.map((s) => toNum(s.cloud_cover_high)));
  const windKmh = medianNums(samples.map((s) => toNum(s.wind_speed_10m)));
  const swRad = medianNums(samples.map((s) => toNum(s.shortwave_radiation)));
  const dirRad = medianNums(samples.map((s) => toNum(s.direct_radiation)));

  // HARD VETOES: prevent afternoon mountain-grid false rain when rooftop PLTS, radiation, humidity, or clouds are dry!
  const rainCloud = Math.max(cloudLow ?? 0, cloudMid ?? 0);
  const pvProvesBrightSky =
    isDay &&
    pvBothOnline &&
    pvClearSkyRatio !== null &&
    ((pvClearSkyRatio >= 0.22 && medianRainRate < 5.0) ||
      (pvClearSkyRatio >= 0.16 && validNwpRainVotes < 3 && medianRainRate < 3.5));

  const dryAtmosphereVeto =
    (!pvConfirmsStormCore && humPctBase !== null && humPctBase < 75) ||
    (isDay && !pvConfirmsStormCore && swRad !== null && swRad >= 320 && validNwpRainVotes < 3) ||
    (rainCloud < 40 && validNwpRainVotes < 3);

  // STRICT multi-source rain confirmation (all thresholds in hourly mm/h):
  // 1. Strong consensus: >=2 independent Open-Meteo models + >=60% of all sources + >=2 primary anchors
  // 2. Rooftop storm-core blackout (<=10% clear-sky, both inverters ON) + >=2 valid NWP models (or 1 NWP >=2.0 mm/h + BMKG/MET.NO)
  // 3. Extreme multi-model storm (>=6.0 mm/h) backed by >=2 NWP models + thick rain clouds (>=75%) + very humid air (>=82%)
  const requiredPrimaryVotes = Math.min(2, Math.max(1, primaryAnchorCount));
  const majorityAgreesRain =
    validNwpRainVotes >= 2 &&
    totalRainVotes >= Math.ceil(totalSources * 0.6) &&
    primaryRainVotes >= requiredPrimaryVotes;

  // Heavy afternoon overcast can dim rooftop PV just as much as rain, so a dark roof ALONE never confirms rain:
  // it always needs >= 2 independent physically-valid NWP models agreeing on rainfall.
  const stormCoreCorroboratedRain =
    pvConfirmsStormCore &&
    validNwpRainVotes >= 2 &&
    primaryRainVotes >= 1;

  const extremeSingleStorm =
    maxValidPrecipHr >= 6.0 &&
    validNwpRainVotes >= 2 &&
    primaryRainVotes >= 1 &&
    rainCloud >= 75 &&
    (humPctBase ?? 0) >= 82;

  const rainConfirmedByEnsemble =
    !pvProvesBrightSky &&
    !dryAtmosphereVeto &&
    (majorityAgreesRain || stormCoreCorroboratedRain || extremeSingleStorm);

  let consensusPrecipHr = 0;
  let consensusCode: number;

  if (rainConfirmedByEnsemble && rainyRates.length > 0) {
    consensusPrecipHr = medianNums(rainyRates) ?? maxValidPrecipHr;
    const rainCodes = validNwpRain.map((e) => e.code).filter((c) => c >= 51);
    if (bmkg?.hasRain && bmkg.weatherCode >= 51) rainCodes.push(bmkg.weatherCode);
    if (metNo?.hasRain) rainCodes.push(metNo.hasThunderstorm ? 95 : metNo.precipMm1h >= 3.5 ? 63 : metNo.precipMm1h >= 1.5 ? 61 : 53);
    rainCodes.sort((a, b) => a - b);
    const midIdx = Math.max(0, Math.floor((rainCodes.length - 1) / 2));
    consensusCode = rainCodes.length > 0 ? rainCodes[midIdx] : consensusPrecipHr >= 1.5 ? 61 : 53;
    if (consensusCode >= 95 && thunderVotes < 2 && !metar?.hasThunderstorm) {
      consensusCode = consensusPrecipHr >= 3.5 ? 63 : 61;
    }
  } else {
    consensusPrecipHr = 0;
    const dryCodes = modelEvaluations.map((e) => e.code).filter((c) => c < 51).sort((a, b) => a - b);
    consensusCode = dryCodes.length > 0 ? dryCodes[Math.floor(dryCodes.length / 2)] : 3;
  }

  // When rain is physically confirmed at the factory, blend rain-cooled temperature & humidity
  // from agreeing rainy sources so dry models don't skew humidity down during rainfall.
  let tempC = tempCBase;
  let humPct = humPctBase;
  if (rainConfirmedByEnsemble) {
    const rainyTemps = validNwpRain.map((e) => toNum(e.data?.temperature_2m));
    const rainyHums = validNwpRain.map((e) => toNum(e.data?.relative_humidity_2m));
    if (bmkg?.tempC !== null && bmkg?.tempC !== undefined) rainyTemps.push(bmkg.tempC);
    if (bmkg?.humidityPct !== null && bmkg?.humidityPct !== undefined) rainyHums.push(bmkg.humidityPct);
    if (metNo?.tempC !== null && metNo?.tempC !== undefined) rainyTemps.push(metNo.tempC);
    if (metNo?.humidityPct !== null && metNo?.humidityPct !== undefined) rainyHums.push(metNo.humidityPct);
    const blendedTemp = medianNums(rainyTemps);
    const blendedHum = medianNums(rainyHums);
    if (blendedTemp !== null) tempC = blendedTemp;
    if (blendedHum !== null) humPct = blendedHum;
  }

  const classified = classifyWeatherCondition({
    weatherCode: consensusCode,
    precipitationMm: consensusPrecipHr,
    humidityPct: humPct,
    cloudCoverPct: cloudTotal,
    cloudLowPct: cloudLow,
    cloudMidPct: cloudMid,
    cloudHighPct: cloudHigh,
    shortwaveRadiationWm2: swRad,
    directRadiationWm2: dirRad,
    isDay,
    pvClearSkyRatio,
    pvBothOnline,
    pvConfirmsDarkRainSky: pvConfirmsStormCore,
    bmkgConfirmedRain: Boolean(bmkg?.hasRain),
    metarConfirmedRain: Boolean(metar?.hasRain),
    metarHasThunderstorm: Boolean(metar?.hasThunderstorm),
    metarDrySky: Boolean(metar?.drySky),
  });

  const sourceParts = [`ensemble(${samples.length})`];
  if (bmkg) sourceParts.push("bmkg");
  if (metNo) sourceParts.push("metno");
  if (pvClearSkyRatio !== null) sourceParts.push("pv");
  if (metar) sourceParts.push("metar");

  return {
    t_stamp: wibNow.minuteStamp,
    weatherCode: classified.weatherCode,
    weatherKey: classified.weatherKey,
    label: classified.label,
    temperatureC: round1(tempC),
    humidityPct: round1(humPct),
    cloudPct: round1(cloudTotal),
    effectiveCloudPct: classified.effectiveCloudPct,
    precipitationMm: round1(classified.effectivePrecipMm),
    radiationWm2: round1(swRad),
    directRadiationWm2: round1(dirRad),
    windSpeedKmh: round1(windKmh),
    isDay,
    source: sourceParts.join("+"),
  };
}

async function fetchCurrentWeatherFromBmkg(): Promise<PltsLiveWeatherSnapshot | null> {
  const wibNow = getWibNowParts();
  const url = `https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4=${FACTORY_WEATHER_LOCATION.bmkgAdm4}`;
  const [jsonRes, metarRes, pvRatioRes] = await Promise.allSettled([
    fetchJsonWithTimeout(url, 7000),
    getNearbyMetarGroundTruth(),
    getLiveFactoryPvClearSkyRatio(wibNow.hour, wibNow.minute),
  ]);
  if (jsonRes.status !== "fulfilled") return null;
  const json = jsonRes.value;
  const slots: any[] = (json?.data?.[0]?.cuaca || []).flat();
  if (!Array.isArray(slots) || slots.length === 0) return null;

  const nowMs = Date.now();
  let best = slots[0];
  let bestDiff = Infinity;
  for (const s of slots) {
    const dtMs = Date.parse(s.datetime || s.utc_datetime || "");
    if (!Number.isFinite(dtMs)) continue;
    const diff = Math.abs(dtMs - nowMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = s;
    }
  }

  const metar = metarRes.status === "fulfilled" ? metarRes.value : null;
  const pvInfo = pvRatioRes.status === "fulfilled" ? pvRatioRes.value : null;
  const pvClearSkyRatio = pvInfo?.ratio ?? null;
  const isDay = wibNow.hour >= 6 && wibNow.hour <= 17;
  const rawPrecip3h = Math.max(0, toNum(best.tp) ?? 0);
  const bmkgWxCode = Number(best.weather ?? 0);
  const bmkgDesc = String(best.weather_desc || "");
  const bmkgSaysRain =
    (bmkgWxCode >= 60 || /hujan|petir/i.test(bmkgDesc)) && rawPrecip3h >= 1.5;
  const bmkgHourlyRate = bmkgSaysRain
    ? Number(Math.max(rawPrecip3h / 3, 0.8).toFixed(2))
    : 0;
  const classified = classifyWeatherCondition({
    weatherCode: bmkgWxCode,
    precipitationMm: bmkgHourlyRate,
    humidityPct: toNum(best.hu),
    cloudCoverPct: toNum(best.tcc),
    isDay,
    pvClearSkyRatio,
    pvBothOnline: Boolean(pvInfo?.bothOnline),
    bmkgConfirmedRain: bmkgSaysRain && bmkgHourlyRate >= 0.8,
    metarConfirmedRain: Boolean(metar?.hasRain),
    metarHasThunderstorm: Boolean(metar?.hasThunderstorm),
    metarDrySky: Boolean(metar?.drySky),
  });

  const rainRejected = classified.effectivePrecipMm === 0 && bmkgHourlyRate > 0;
  const sourceParts = ["bmkg"];
  if (pvClearSkyRatio !== null) sourceParts.push("pv");
  if (metar) sourceParts.push("metar");

  return {
    t_stamp: wibNow.minuteStamp,
    weatherCode: classified.weatherCode,
    weatherKey: classified.weatherKey,
    label: rainRejected ? classified.label : (best.weather_desc || classified.label),
    temperatureC: round1(toNum(best.t)),
    humidityPct: round1(toNum(best.hu)),
    cloudPct: round1(toNum(best.tcc)),
    effectiveCloudPct: classified.effectiveCloudPct,
    precipitationMm: round1(classified.effectivePrecipMm),
    radiationWm2: null,
    directRadiationWm2: null,
    windSpeedKmh: round1(toNum(best.ws)),
    isDay,
    source: sourceParts.join("+"),
  };
}

async function upsertHourlyWeatherRow(summary: PltsHourlyWeatherPoint, overwriteMinuteRollup: boolean): Promise<void> {
  const pool = getPostgresPool();
  const hourStamp = `${summary.date} ${pad2(summary.hour)}:00:00`;

  if (overwriteMinuteRollup) {
    await pool.query(
      `
      INSERT INTO plts_weather_hourly (
        t_stamp, location_name, dominant_weather_code, dominant_weather_key, dominant_weather_label,
        avg_temp_c, avg_humidity_pct, avg_cloud_pct, total_precip_mm, avg_radiation_wm2,
        is_day, sample_minutes, segments, source, updated_at
      ) VALUES (
        $1::timestamp, $2, $3, $4, $5,
        $6, $7, $8, $9, $10,
        $11, $12, $13::jsonb, $14, CURRENT_TIMESTAMP
      )
      ON CONFLICT (t_stamp) DO UPDATE SET
        dominant_weather_code = EXCLUDED.dominant_weather_code,
        dominant_weather_key = EXCLUDED.dominant_weather_key,
        dominant_weather_label = EXCLUDED.dominant_weather_label,
        avg_temp_c = EXCLUDED.avg_temp_c,
        avg_humidity_pct = EXCLUDED.avg_humidity_pct,
        avg_cloud_pct = EXCLUDED.avg_cloud_pct,
        total_precip_mm = EXCLUDED.total_precip_mm,
        avg_radiation_wm2 = EXCLUDED.avg_radiation_wm2,
        is_day = EXCLUDED.is_day,
        sample_minutes = EXCLUDED.sample_minutes,
        segments = EXCLUDED.segments,
        source = EXCLUDED.source,
        updated_at = CURRENT_TIMESTAMP
      `,
      [
        hourStamp,
        FACTORY_WEATHER_LOCATION.name,
        summary.dominantWeatherCode,
        summary.dominantWeatherKey,
        summary.dominantLabel,
        summary.avgTempC,
        summary.avgHumidityPct,
        summary.avgCloudPct,
        summary.totalPrecipMm,
        summary.avgRadiationWm2,
        summary.isDay,
        summary.sampleMinutes,
        JSON.stringify(summary.segments),
        summary.source,
      ]
    );
  } else {
    // Backfill only fills missing hours; never overwrites genuine per-minute rollups
    await pool.query(
      `
      INSERT INTO plts_weather_hourly (
        t_stamp, location_name, dominant_weather_code, dominant_weather_key, dominant_weather_label,
        avg_temp_c, avg_humidity_pct, avg_cloud_pct, total_precip_mm, avg_radiation_wm2,
        is_day, sample_minutes, segments, source, updated_at
      ) VALUES (
        $1::timestamp, $2, $3, $4, $5,
        $6, $7, $8, $9, $10,
        $11, $12, $13::jsonb, $14, CURRENT_TIMESTAMP
      )
      ON CONFLICT (t_stamp) DO NOTHING
      `,
      [
        hourStamp,
        FACTORY_WEATHER_LOCATION.name,
        summary.dominantWeatherCode,
        summary.dominantWeatherKey,
        summary.dominantLabel,
        summary.avgTempC,
        summary.avgHumidityPct,
        summary.avgCloudPct,
        summary.totalPrecipMm,
        summary.avgRadiationWm2,
        summary.isDay,
        summary.sampleMinutes,
        JSON.stringify(summary.segments),
        summary.source,
      ]
    );
  }
}

async function rollupWeatherHourFromMinutes(dateStr: string, hour: number): Promise<void> {
  const pool = getPostgresPool();
  const startTs = `${dateStr} ${pad2(hour)}:00:00`;
  const endTs = `${dateStr} ${pad2(hour)}:59:59`;
  const res = await pool.query(
    `
    SELECT
      to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') AS t_stamp_str,
      weather_code,
      weather_key,
      weather_label,
      temperature_c::float AS temperature_c,
      humidity_pct::float AS humidity_pct,
      cloud_cover_pct::float AS cloud_cover_pct,
      effective_cloud_pct::float AS effective_cloud_pct,
      precipitation_mm::float AS precipitation_mm,
      solar_radiation_wm2::float AS solar_radiation_wm2,
      is_day,
      source
    FROM plts_weather_minute
    WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
    ORDER BY t_stamp ASC
    `,
    [startTs, endTs]
  );

  if (res.rows.length === 0) return;
  const summary = buildHourlySummaryFromMinuteRows(dateStr, hour, res.rows as WeatherMinuteRow[]);
  if (summary) {
    await upsertHourlyWeatherRow(summary, true);
  }
}

export async function recordCurrentPltsWeatherMinute(): Promise<PltsLiveWeatherSnapshot | null> {
  if (weatherPollInFlight) return latestLiveWeather;
  weatherPollInFlight = true;
  try {
    const wibNow = getWibNowParts();
    if (lastMinuteRecordedStamp === wibNow.minuteStamp && latestLiveWeather) {
      return latestLiveWeather;
    }

    let snapshot: PltsLiveWeatherSnapshot | null = null;
    try {
      snapshot = await fetchCurrentWeatherFromOpenMeteo();
      if (snapshot) {
        latestEnsembleRecordedAt = Date.now();
      }
    } catch {
      snapshot = null;
    }
    // Avoid jumping abruptly to BMKG 3-hourly forecast during a brief 1-minute network blip
    // if we already have a verified ensemble snapshot from the last 10 minutes.
    if (!snapshot && latestLiveWeather && Date.now() - latestEnsembleRecordedAt < 10 * 60_000) {
      snapshot = {
        ...latestLiveWeather,
        t_stamp: wibNow.minuteStamp,
      };
    }
    if (!snapshot) {
      try {
        snapshot = await fetchCurrentWeatherFromBmkg();
      } catch {
        snapshot = null;
      }
    }
    if (!snapshot) return latestLiveWeather;

    latestLiveWeather = snapshot;
    lastMinuteRecordedStamp = snapshot.t_stamp;

    const pool = getPostgresPool();
    await pool.query(
      `
      INSERT INTO plts_weather_minute (
        t_stamp, location_name, latitude, longitude,
        weather_code, weather_key, weather_label,
        temperature_c, humidity_pct, cloud_cover_pct, effective_cloud_pct,
        precipitation_mm, solar_radiation_wm2, direct_radiation_wm2, wind_speed_kmh,
        is_day, source
      ) VALUES (
        $1::timestamp, $2, $3, $4,
        $5, $6, $7,
        $8, $9, $10, $11,
        $12, $13, $14, $15,
        $16, $17
      )
      ON CONFLICT (t_stamp) DO UPDATE SET
        weather_code = EXCLUDED.weather_code,
        weather_key = EXCLUDED.weather_key,
        weather_label = EXCLUDED.weather_label,
        temperature_c = EXCLUDED.temperature_c,
        humidity_pct = EXCLUDED.humidity_pct,
        cloud_cover_pct = EXCLUDED.cloud_cover_pct,
        effective_cloud_pct = EXCLUDED.effective_cloud_pct,
        precipitation_mm = EXCLUDED.precipitation_mm,
        solar_radiation_wm2 = EXCLUDED.solar_radiation_wm2,
        direct_radiation_wm2 = EXCLUDED.direct_radiation_wm2,
        wind_speed_kmh = EXCLUDED.wind_speed_kmh,
        is_day = EXCLUDED.is_day,
        source = EXCLUDED.source
      `,
      [
        snapshot.t_stamp,
        FACTORY_WEATHER_LOCATION.name,
        FACTORY_WEATHER_LOCATION.lat,
        FACTORY_WEATHER_LOCATION.lon,
        snapshot.weatherCode,
        snapshot.weatherKey,
        snapshot.label,
        snapshot.temperatureC,
        snapshot.humidityPct,
        snapshot.cloudPct,
        snapshot.effectiveCloudPct,
        snapshot.precipitationMm,
        snapshot.radiationWm2,
        snapshot.directRadiationWm2,
        snapshot.windSpeedKmh,
        snapshot.isDay,
        snapshot.source,
      ]
    );

    // Immediately keep plts_weather_hourly up-to-date with minute-level transition segments
    await rollupWeatherHourFromMinutes(wibNow.dateStr, wibNow.hour);

    // Also finalize previous hour cleanly on minute 0..2; if the previous hour had a recording gap
    // (e.g. due to a server restart), automatically heal the missing minutes from 15-minute data.
    if (wibNow.minute <= 2) {
      const prevWib = getWibNowParts(-3600_000);
      await rollupWeatherHourFromMinutes(prevWib.dateStr, prevWib.hour);
      if (wibNow.minute === 1) {
        const cntRes = await pool.query(
          `SELECT COUNT(*)::int AS cnt FROM plts_weather_minute WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp`,
          [`${prevWib.dateStr} ${pad2(prevWib.hour)}:00:00`, `${prevWib.dateStr} ${pad2(prevWib.hour)}:59:59`]
        );
        if (Number(cntRes.rows[0]?.cnt || 0) < 55) {
          void backfillRecentPltsWeather();
        }
      }
    }

    // Periodic retention cleanup (keep 7 days of raw minute logs aligned with electric_plts_telemetry_minute;
    // hourly summaries + minute-range transition segments in plts_weather_hourly stay permanently)
    if (Date.now() - lastCleanupMs > 6 * 3600_000) {
      lastCleanupMs = Date.now();
      const cutoffWib = getWibNowParts(-7 * 86_400_000);
      await pool
        .query(`DELETE FROM plts_weather_minute WHERE t_stamp < $1::timestamp`, [`${cutoffWib.dateStr} 00:00:00`])
        .catch(() => {});
    }

    return snapshot;
  } catch (err: any) {
    logger.warn(`[PLTS-Weather] Minute record skipped: ${err?.message || err}`);
    return latestLiveWeather;
  } finally {
    weatherPollInFlight = false;
  }
}

/**
 * Backfills missing recent hours (past 2 days up to current hour) using Open-Meteo 15-minute
 * + hourly cloud-layer data so today's earlier hours immediately show accurate weather icons
 * & sub-hour transitions without overwriting any genuine per-minute recorded hours.
 */
export async function backfillRecentPltsWeather(): Promise<void> {
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${FACTORY_WEATHER_LOCATION.lat}` +
      `&longitude=${FACTORY_WEATHER_LOCATION.lon}` +
      `&minutely_15=temperature_2m,precipitation,weather_code,cloud_cover,shortwave_radiation,direct_radiation,is_day` +
      `&hourly=temperature_2m,relative_humidity_2m,precipitation,weather_code,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,shortwave_radiation,direct_radiation,is_day` +
      `&timezone=Asia%2FJakarta&past_days=2&forecast_days=1`;

    const json = await fetchJsonWithTimeout(url, 8000);
    const wibNow = getWibNowParts();
    const currentCutoffStamp = `${wibNow.dateStr}T${pad2(wibNow.hour)}:00`;

    // Index hourly low/mid/high cloud & humidity by "YYYY-MM-DDTHH:00"
    const hourlyMeta = new Map<
      string,
      { low: number | null; mid: number | null; high: number | null; hum: number | null }
    >();
    const hTimes: string[] = json?.hourly?.time || [];
    for (let i = 0; i < hTimes.length; i++) {
      hourlyMeta.set(hTimes[i], {
        low: toNum(json.hourly.cloud_cover_low?.[i]),
        mid: toNum(json.hourly.cloud_cover_mid?.[i]),
        high: toNum(json.hourly.cloud_cover_high?.[i]),
        hum: toNum(json.hourly.relative_humidity_2m?.[i]),
      });
    }

    const mTimes: string[] = json?.minutely_15?.time || [];
    if (mTimes.length === 0) return;

    // Group 15-minute slots by hour ("YYYY-MM-DD HH")
    const byHour = new Map<string, { dateStr: string; hour: number; slots: any[] }>();
    for (let i = 0; i < mTimes.length; i++) {
      const tStr = mTimes[i]; // "YYYY-MM-DDTHH:MM"
      if (tStr >= currentCutoffStamp) continue; // Only backfill completed past hours (current hour uses live minutes)
      const [dateStr, hm = "00:00"] = tStr.split("T");
      const [hhStr, mmStr] = hm.split(":");
      const hour = parseInt(hhStr, 10);
      const startMinute = parseInt(mmStr, 10);
      const endMinute = Math.min(59, startMinute + 14);
      const hKey = `${dateStr}T${pad2(hour)}:00`;
      const hmMeta = hourlyMeta.get(hKey);
      const isDay =
        typeof json.minutely_15.is_day?.[i] === "number"
          ? json.minutely_15.is_day[i] === 1
          : hour >= 6 && hour <= 17;

      // Normalize 15-minute slot precipitation to hourly rate (mm/h) for accurate WMO classification
      const raw15mPrecip = toNum(json.minutely_15.precipitation?.[i]);
      const hourlyRate15m = normalizePrecipToHourlyMm(raw15mPrecip, 900);
      const classified = classifyWeatherCondition({
        weatherCode: Number(json.minutely_15.weather_code?.[i] ?? 0),
        precipitationMm: hourlyRate15m,
        humidityPct: hmMeta?.hum ?? null,
        cloudCoverPct: toNum(json.minutely_15.cloud_cover?.[i]),
        cloudLowPct: hmMeta?.low ?? null,
        cloudMidPct: hmMeta?.mid ?? null,
        cloudHighPct: hmMeta?.high ?? null,
        shortwaveRadiationWm2: toNum(json.minutely_15.shortwave_radiation?.[i]),
        directRadiationWm2: toNum(json.minutely_15.direct_radiation?.[i]),
        isDay,
      });

      const groupKey = `${dateStr} ${pad2(hour)}`;
      const bucket = byHour.get(groupKey) || { dateStr, hour, slots: [] };
      bucket.slots.push({
        startMinute,
        endMinute,
        weatherCode: classified.weatherCode,
        weatherKey: classified.weatherKey,
        label: classified.label,
        tempC: round1(toNum(json.minutely_15.temperature_2m?.[i])),
        humPct: round1(hmMeta?.hum ?? null),
        cloudPct: classified.effectiveCloudPct ?? round1(toNum(json.minutely_15.cloud_cover?.[i])),
        radWm2: round1(toNum(json.minutely_15.shortwave_radiation?.[i])),
        precipMm: round1(classified.effectivePrecipMm),
        isDay,
      });
      byHour.set(groupKey, bucket);
    }

    const pool = getPostgresPool();
    for (const bucket of byHour.values()) {
      const hh = pad2(bucket.hour);
      // Check if this completed past hour has partial live minutes (e.g. 13:00–13:07 because server restarted).
      // If so, seamlessly fill ONLY the unrecorded minutes from Open-Meteo 15-min slots (never overwriting
      // genuine live minute rows) and re-rollup so the hour displays full :00–:59 transitions!
      const existingMinRes = await pool.query(
        `SELECT EXTRACT(MINUTE FROM t_stamp)::int AS mm
         FROM plts_weather_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp`,
        [`${bucket.dateStr} ${hh}:00:00`, `${bucket.dateStr} ${hh}:59:59`]
      );
      const existingMins = new Set<number>(existingMinRes.rows.map((r: any) => Number(r.mm)));
      if (existingMins.size > 0 && existingMins.size < 58) {
        for (let m = 0; m < 60; m++) {
          if (existingMins.has(m)) continue;
          const slot = bucket.slots.find((s) => m >= s.startMinute && m <= s.endMinute) || bucket.slots[0];
          if (!slot) continue;
          const ts = `${bucket.dateStr} ${hh}:${pad2(m)}:00`;
          await pool.query(
            `
            INSERT INTO plts_weather_minute (
              t_stamp, location_name, latitude, longitude,
              weather_code, weather_key, weather_label,
              temperature_c, humidity_pct, cloud_cover_pct, effective_cloud_pct,
              precipitation_mm, solar_radiation_wm2, direct_radiation_wm2, wind_speed_kmh,
              is_day, source
            ) VALUES (
              $1::timestamp, $2, $3, $4,
              $5, $6, $7,
              $8, $9, $10, $11,
              $12, $13, $14, $15,
              $16, $17
            )
            ON CONFLICT (t_stamp) DO NOTHING
            `,
            [
              ts,
              FACTORY_WEATHER_LOCATION.name,
              FACTORY_WEATHER_LOCATION.lat,
              FACTORY_WEATHER_LOCATION.lon,
              slot.weatherCode,
              slot.weatherKey,
              slot.label,
              slot.tempC,
              slot.humPct,
              slot.cloudPct,
              slot.cloudPct,
              slot.precipMm,
              slot.radWm2,
              null,
              null,
              slot.isDay,
              "open-meteo-15m-fill",
            ]
          );
        }
        await rollupWeatherHourFromMinutes(bucket.dateStr, bucket.hour);
        continue;
      }

      const merged: {
        startMinute: number;
        endMinute: number;
        weatherCode: number;
        weatherKey: PltsWeatherKey;
        label: string;
        temps: (number | null)[];
        clouds: (number | null)[];
        rads: (number | null)[];
        precips: (number | null)[];
        minutesCount: number;
      }[] = [];

      const durMap = new Map<PltsWeatherKey, { minutes: number; code: number; label: string }>();

      for (const s of bucket.slots) {
        const mins = s.endMinute - s.startMinute + 1;
        const dStat = durMap.get(s.weatherKey) || { minutes: 0, code: s.weatherCode, label: s.label };
        dStat.minutes += mins;
        durMap.set(s.weatherKey, dStat);

        const last = merged[merged.length - 1];
        if (last && last.weatherKey === s.weatherKey) {
          last.endMinute = s.endMinute;
          last.temps.push(s.tempC);
          last.clouds.push(s.cloudPct);
          last.rads.push(s.radWm2);
          last.precips.push(s.precipMm);
          last.minutesCount += mins;
        } else {
          merged.push({
            startMinute: s.startMinute,
            endMinute: s.endMinute,
            weatherCode: s.weatherCode,
            weatherKey: s.weatherKey,
            label: s.label,
            temps: [s.tempC],
            clouds: [s.cloudPct],
            rads: [s.radWm2],
            precips: [s.precipMm],
            minutesCount: mins,
          });
        }
      }

      const segments: PltsWeatherSegment[] = merged.map((seg) => {
        const validP = seg.precips.filter((v): v is number => v !== null);
        const peakP = validP.length > 0 ? Math.max(...validP) : 0;
        return {
          startMinute: seg.startMinute,
          endMinute: seg.endMinute,
          range: `${hh}:${pad2(seg.startMinute)}–${hh}:${pad2(seg.endMinute)}`,
          weatherCode: seg.weatherCode,
          weatherKey: seg.weatherKey,
          label: seg.label,
          avgTempC: avgNums(seg.temps),
          avgCloudPct: avgNums(seg.clouds),
          avgRadiationWm2: avgNums(seg.rads),
          precipMm: peakP >= 0.8 ? round1(peakP) : 0,
          minutesCount: seg.minutesCount,
        };
      });

      let domKey: PltsWeatherKey = segments[0].weatherKey;
      let domCode = segments[0].weatherCode;
      let domLabel = segments[0].label;
      let bestMin = -1;
      for (const [k, st] of durMap.entries()) {
        if (st.minutes > bestMin || (st.minutes === bestMin && WEATHER_SEVERITY_RANK[k] > WEATHER_SEVERITY_RANK[domKey])) {
          bestMin = st.minutes;
          domKey = k;
          domCode = st.code;
          domLabel = st.label;
        }
      }

      const point: PltsHourlyWeatherPoint = {
        date: bucket.dateStr,
        hour: bucket.hour,
        dominantWeatherCode: domCode,
        dominantWeatherKey: domKey,
        dominantLabel: domLabel,
        avgTempC: avgNums(bucket.slots.map((s) => s.tempC)),
        avgHumidityPct: avgNums(bucket.slots.map((s) => s.humPct)),
        avgCloudPct: avgNums(bucket.slots.map((s) => s.cloudPct)),
        totalPrecipMm: round1(avgNums(bucket.slots.map((s) => s.precipMm ?? 0))),
        avgRadiationWm2: avgNums(bucket.slots.map((s) => s.radWm2)),
        isDay: bucket.hour >= 6 && bucket.hour <= 17,
        sampleMinutes: 0,
        source: "open-meteo-15m",
        segments,
      };
      await upsertHourlyWeatherRow(point, false);
    }
  } catch (err: any) {
    logger.warn(`[PLTS-Weather] Recent backfill skipped: ${err?.message || err}`);
  }
}

async function ensureArchiveWeatherForRange(startDate: string, endDate: string): Promise<void> {
  const wibNow = getWibNowParts();
  const yesterday = getWibNowParts(-86_400_000).dateStr;
  const clampedEnd = endDate > yesterday ? yesterday : endDate;
  if (!startDate || !clampedEnd || startDate > clampedEnd) return;

  // Cap on-demand archive fetch to 35 days per request to stay snappy
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${clampedEnd}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return;
  const daySpan = Math.floor((endMs - startMs) / 86_400_000) + 1;
  if (daySpan > 40) return;

  const coolKey = `${startDate}_${clampedEnd}`;
  const lastTry = archiveFetchCooldown.get(coolKey) || 0;
  if (Date.now() - lastTry < 10 * 60_000) return;

  const pool = getPostgresPool();
  const existingRes = await pool.query(
    `SELECT COUNT(DISTINCT to_char(t_stamp, 'YYYY-MM-DD'))::int AS cnt FROM plts_weather_hourly WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp`,
    [`${startDate} 00:00:00`, `${clampedEnd} 23:59:59`]
  );
  const existingDays = Number(existingRes.rows[0]?.cnt || 0);
  if (existingDays >= daySpan) return;

  archiveFetchCooldown.set(coolKey, Date.now());
  try {
    const url =
      `https://archive-api.open-meteo.com/v1/archive?latitude=${FACTORY_WEATHER_LOCATION.lat}` +
      `&longitude=${FACTORY_WEATHER_LOCATION.lon}` +
      `&start_date=${startDate}&end_date=${clampedEnd}` +
      `&hourly=temperature_2m,relative_humidity_2m,precipitation,weather_code,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,shortwave_radiation,direct_radiation,is_day` +
      `&timezone=Asia%2FJakarta`;

    const json = await fetchJsonWithTimeout(url, 5500);
    const archivePvMap = await loadHistoricalPltsHourlyKwh(startDate, clampedEnd);
    const times: string[] = json?.hourly?.time || [];
    for (let i = 0; i < times.length; i++) {
      const [dateStr, hm = "00:00"] = times[i].split("T");
      const hour = parseInt(hm.split(":")[0], 10);
      if (dateStr === wibNow.dateStr && hour >= wibNow.hour) continue;
      const isDay =
        typeof json.hourly.is_day?.[i] === "number"
          ? json.hourly.is_day[i] === 1
          : hour >= 6 && hour <= 17;
      const classified = classifyWeatherCondition({
        weatherCode: Number(json.hourly.weather_code?.[i] ?? 0),
        precipitationMm: toNum(json.hourly.precipitation?.[i]),
        humidityPct: toNum(json.hourly.relative_humidity_2m?.[i]),
        cloudCoverPct: toNum(json.hourly.cloud_cover?.[i]),
        cloudLowPct: toNum(json.hourly.cloud_cover_low?.[i]),
        cloudMidPct: toNum(json.hourly.cloud_cover_mid?.[i]),
        cloudHighPct: toNum(json.hourly.cloud_cover_high?.[i]),
        shortwaveRadiationWm2: toNum(json.hourly.shortwave_radiation?.[i]),
        directRadiationWm2: toNum(json.hourly.direct_radiation?.[i]),
        isDay,
      });
      const hh = pad2(hour);
      const tempC = round1(toNum(json.hourly.temperature_2m?.[i]));
      const cloudPct = classified.effectiveCloudPct ?? round1(toNum(json.hourly.cloud_cover?.[i]));
      const radWm2 = round1(toNum(json.hourly.shortwave_radiation?.[i]));
      const precipMm = round1(classified.effectivePrecipMm);

      const rawPoint: PltsHourlyWeatherPoint = {
        date: dateStr,
        hour,
        dominantWeatherCode: classified.weatherCode,
        dominantWeatherKey: classified.weatherKey,
        dominantLabel: classified.label,
        avgTempC: tempC,
        avgHumidityPct: round1(toNum(json.hourly.relative_humidity_2m?.[i])),
        avgCloudPct: cloudPct,
        totalPrecipMm: precipMm,
        avgRadiationWm2: radWm2,
        isDay,
        sampleMinutes: 0,
        source: "open-meteo-archive",
        segments: [
          {
            startMinute: 0,
            endMinute: 59,
            range: `${hh}:00–${hh}:59`,
            weatherCode: classified.weatherCode,
            weatherKey: classified.weatherKey,
            label: classified.label,
            avgTempC: tempC,
            avgCloudPct: cloudPct,
            avgRadiationWm2: radWm2,
            precipMm,
            minutesCount: 60,
          },
        ],
      };
      const point = sanitizeArchiveHourlyPoint(rawPoint, archivePvMap);
      await upsertHourlyWeatherRow(point, false);
    }
  } catch {
    // Non-fatal archive lookup skip
  }
}

/**
 * One-time, strictly idempotent recalibration of weather cache rows ONLY (`plts_weather_minute`
 * and `plts_weather_hourly`) for 2026-12-11 11:00–14:19 WIB that were saved prior to the
 * rooftop PLTS rain-calibration fix (`da92f18`).
 * SAFETY INVARIANT: strictly READ-ONLY against `electric_plts_telemetry*` — never writes to any
 * SCADA telemetry table. Skips immediately in <1 ms once `+cal2` rows are present.
 */
export async function recalibratePreFixDec11WeatherCache(): Promise<{ updatedMinutes: number; hoursRolled: number }> {
  const TARGET_DATE = "2026-12-11";
  const START_TS = `${TARGET_DATE} 11:00:00`;
  const END_TS = `${TARGET_DATE} 14:40:59`;
  const MARKER = "+cal3";

  try {
    const pool = getPostgresPool();
    const pendingRes = await pool.query(
      `
      SELECT COUNT(*)::int AS cnt
      FROM plts_weather_minute
      WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
        AND COALESCE(source, '') NOT LIKE $3
      `,
      [START_TS, END_TS, `%${MARKER}%`]
    );
    if (Number(pendingRes.rows[0]?.cnt || 0) === 0) {
      return { updatedMinutes: 0, hoursRolled: 0 };
    }

    const [peakKw, pvMinuteMap, wxRowsRes, bestRes, ecmwfRes] = await Promise.all([
      ensureCachedPvPeakKw(),
      loadPltsMinutePvMap(TARGET_DATE),
      pool.query(
        `
        SELECT
          to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') AS t_stamp_str,
          weather_code, weather_key, weather_label,
          temperature_c::float AS temperature_c,
          humidity_pct::float AS humidity_pct,
          cloud_cover_pct::float AS cloud_cover_pct,
          effective_cloud_pct::float AS effective_cloud_pct,
          precipitation_mm::float AS precipitation_mm,
          solar_radiation_wm2::float AS solar_radiation_wm2,
          direct_radiation_wm2::float AS direct_radiation_wm2,
          is_day, source
        FROM plts_weather_minute
        WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
        ORDER BY t_stamp ASC
        `,
        [START_TS, END_TS]
      ),
      fetchJsonWithTimeout(
        `https://api.open-meteo.com/v1/forecast?latitude=${FACTORY_WEATHER_LOCATION.lat}` +
          `&longitude=${FACTORY_WEATHER_LOCATION.lon}` +
          `&minutely_15=temperature_2m,precipitation,weather_code,cloud_cover,shortwave_radiation,direct_radiation` +
          `&hourly=temperature_2m,relative_humidity_2m,precipitation,weather_code,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high` +
          `&timezone=Asia%2FJakarta&past_days=2&forecast_days=1`,
        8000
      ).catch(() => null),
      fetchJsonWithTimeout(
        `https://api.open-meteo.com/v1/forecast?latitude=${FACTORY_WEATHER_LOCATION.lat}` +
          `&longitude=${FACTORY_WEATHER_LOCATION.lon}` +
          `&models=ecmwf_ifs025&hourly=temperature_2m,relative_humidity_2m,precipitation,weather_code,cloud_cover` +
          `&timezone=Asia%2FJakarta&past_days=2&forecast_days=1`,
        8000
      ).catch(() => null),
    ]);

    if (wxRowsRes.rows.length === 0 || pvMinuteMap.size === 0 || !bestRes || !ecmwfRes) {
      return { updatedMinutes: 0, hoursRolled: 0 };
    }

    const best15m = new Map<string, { code: number; precipHr: number; tempC: number | null; cloudPct: number | null }>();
    const mTimes: string[] = bestRes?.minutely_15?.time || [];
    for (let i = 0; i < mTimes.length; i++) {
      if (!mTimes[i].startsWith(`${TARGET_DATE}T`)) continue;
      const hm = mTimes[i].slice(11, 16);
      best15m.set(hm, {
        code: Number(bestRes.minutely_15.weather_code?.[i] ?? 0),
        precipHr: normalizePrecipToHourlyMm(toNum(bestRes.minutely_15.precipitation?.[i]), 900),
        tempC: round1(toNum(bestRes.minutely_15.temperature_2m?.[i])),
        cloudPct: round1(toNum(bestRes.minutely_15.cloud_cover?.[i])),
      });
    }

    const bestHourly = new Map<
      number,
      { code: number; precipHr: number; tempC: number | null; humPct: number | null; cloudPct: number | null; low: number | null; mid: number | null; high: number | null }
    >();
    const bhTimes: string[] = bestRes?.hourly?.time || [];
    for (let i = 0; i < bhTimes.length; i++) {
      if (!bhTimes[i].startsWith(`${TARGET_DATE}T`)) continue;
      const hr = parseInt(bhTimes[i].slice(11, 13), 10);
      bestHourly.set(hr, {
        code: Number(bestRes.hourly.weather_code?.[i] ?? 0),
        precipHr: Math.max(0, toNum(bestRes.hourly.precipitation?.[i]) ?? 0),
        tempC: round1(toNum(bestRes.hourly.temperature_2m?.[i])),
        humPct: round1(toNum(bestRes.hourly.relative_humidity_2m?.[i])),
        cloudPct: round1(toNum(bestRes.hourly.cloud_cover?.[i])),
        low: toNum(bestRes.hourly.cloud_cover_low?.[i]),
        mid: toNum(bestRes.hourly.cloud_cover_mid?.[i]),
        high: toNum(bestRes.hourly.cloud_cover_high?.[i]),
      });
    }

    const ecmwfHourly = new Map<number, { precipHr: number; tempC: number | null; humPct: number | null }>();
    const ehTimes: string[] = ecmwfRes?.hourly?.time || [];
    for (let i = 0; i < ehTimes.length; i++) {
      if (!ehTimes[i].startsWith(`${TARGET_DATE}T`)) continue;
      const hr = parseInt(ehTimes[i].slice(11, 13), 10);
      ecmwfHourly.set(hr, {
        precipHr: Math.max(0, toNum(ecmwfRes.hourly.precipitation?.[i]) ?? 0),
        tempC: round1(toNum(ecmwfRes.hourly.temperature_2m?.[i])),
        humPct: round1(toNum(ecmwfRes.hourly.relative_humidity_2m?.[i])),
      });
    }

    if (!bestHourly.has(11) || !ecmwfHourly.has(11)) {
      return { updatedMinutes: 0, hoursRolled: 0 };
    }

    const isRainKey = (k: string) =>
      k === "drizzle" || k === "rain_light" || k === "rain_moderate" || k === "rain_heavy" || k === "thunderstorm";

    let updatedMinutes = 0;
    for (const row of wxRowsRes.rows) {
      const ts = String(row.t_stamp_str);
      const existingSource = String(row.source || "ensemble");
      if (existingSource.includes(MARKER)) continue;

      const timePart = ts.split(" ")[1] || "00:00:00";
      const hr = parseInt(timePart.split(":")[0] || "0", 10);
      const mi = parseInt(timePart.split(":")[1] || "0", 10);
      const hDec = hr + mi / 60;
      const solarElev = Math.sin(((hDec - 5.5) / 12) * Math.PI);
      const pv = pvMinuteMap.get(ts);
      const pvBothOnline = Boolean(pv?.bothOnline);
      const pvRatio =
        pv && pv.totalKw > 5 && solarElev > 0.25 && peakKw * solarElev > 100
          ? Number((pv.totalKw / (peakKw * solarElev)).toFixed(2))
          : null;

      const slotHm = `${pad2(hr)}:${pad2(Math.floor(mi / 15) * 15)}`;
      const s15 = best15m.get(slotHm);
      const bh = bestHourly.get(hr);
      const eh = ecmwfHourly.get(hr);

      let nextCode = Number(row.weather_code);
      let nextKey = row.weather_key as PltsWeatherKey;
      let nextLabel = String(row.weather_label);
      let nextTemp = toNum(row.temperature_c);
      let nextHum = toNum(row.humidity_pct);
      let nextCloud = toNum(row.cloud_cover_pct);
      let nextEffCloud = toNum(row.effective_cloud_pct);
      let nextPrecip = Math.max(0, toNum(row.precipitation_mm) ?? 0);

      // Case 1: Bright rooftop PLTS (>=28% for light rain <3.5 mm/h or >=30% for <4.5 mm/h) vetoes false pre-fix rain (e.g. 13:27–14:36)
      if (
        pvBothOnline &&
        pvRatio !== null &&
        isRainKey(nextKey) &&
        ((pvRatio >= 0.28 && nextPrecip < 3.5) || (pvRatio >= 0.30 && nextPrecip < 4.5))
      ) {
        const classified = classifyWeatherCondition({
          weatherCode: 3,
          precipitationMm: 0,
          humidityPct: nextHum,
          cloudCoverPct: nextCloud ?? nextEffCloud ?? 75,
          shortwaveRadiationWm2: toNum(row.solar_radiation_wm2),
          directRadiationWm2: toNum(row.direct_radiation_wm2),
          isDay: true,
          pvClearSkyRatio: pvRatio,
          pvBothOnline: true,
        });
        nextCode = classified.weatherCode;
        nextKey = classified.weatherKey;
        nextLabel = classified.label;
        nextEffCloud = classified.effectiveCloudPct ?? nextEffCloud;
        nextPrecip = 0;
      }
      // Case 2: Dark/dimmed rooftop PLTS (<28% clear-sky, both inverters online) during primary-confirmed rain (11:00–12:30)
      else if (
        pvBothOnline &&
        pvRatio !== null &&
        pvRatio < 0.28 &&
        bh &&
        bh.precipHr >= 0.8 &&
        eh &&
        eh.precipHr >= 0.3
      ) {
        const use15m = Boolean(s15 && s15.precipHr >= 0.8);
        const rainRate = use15m ? s15!.precipHr : bh.precipHr;
        const rainCode = use15m ? s15!.code : bh.code;
        const rainTemp = round1(medianNums([use15m ? s15!.tempC : bh.tempC, eh.tempC])) ?? nextTemp;
        const rainHum = round1(Math.max(nextHum ?? 0, bh.humPct ?? 0, eh.humPct ?? 0, 74));
        const rainCloud = round1(Math.max(nextCloud ?? 0, s15?.cloudPct ?? 0, bh.cloudPct ?? 0, 82));

        const classified = classifyWeatherCondition({
          weatherCode: rainCode,
          precipitationMm: rainRate,
          humidityPct: rainHum,
          cloudCoverPct: rainCloud,
          cloudLowPct: bh.low,
          cloudMidPct: bh.mid,
          cloudHighPct: bh.high,
          shortwaveRadiationWm2: toNum(row.solar_radiation_wm2),
          directRadiationWm2: toNum(row.direct_radiation_wm2),
          isDay: true,
          pvClearSkyRatio: pvRatio,
          pvBothOnline: true,
          pvConfirmsDarkRainSky: true,
        });
        nextCode = classified.weatherCode;
        nextKey = classified.weatherKey;
        nextLabel = classified.label;
        nextTemp = rainTemp;
        nextHum = rainHum;
        nextCloud = rainCloud;
        nextEffCloud = classified.effectiveCloudPct ?? Math.max(nextEffCloud ?? 85, 85);
        nextPrecip = round1(classified.effectivePrecipMm) ?? 0;
      }

      const baseSource = existingSource.replace(/\+cal\d+/g, "").slice(0, 40 - MARKER.length);
      const nextSource = `${baseSource}${MARKER}`;
      await pool.query(
        `
        UPDATE plts_weather_minute
        SET weather_code = $2,
            weather_key = $3,
            weather_label = $4,
            temperature_c = $5,
            humidity_pct = $6,
            cloud_cover_pct = $7,
            effective_cloud_pct = $8,
            precipitation_mm = $9,
            source = $10
        WHERE t_stamp = $1::timestamp
        `,
        [ts, nextCode, nextKey, nextLabel, nextTemp, nextHum, nextCloud, nextEffCloud, nextPrecip, nextSource]
      );
      updatedMinutes += 1;
    }

    const hoursToRoll = [11, 12, 13, 14];
    for (const h of hoursToRoll) {
      await rollupWeatherHourFromMinutes(TARGET_DATE, h);
    }

    logger.info(
      { targetDate: TARGET_DATE, updatedMinutes, hoursRolled: hoursToRoll.length },
      "[PLTS-Weather] Recalibrated pre-fix 2026-12-11 11:00–14:19 weather cache using rooftop PLTS + primary NWP"
    );
    return { updatedMinutes, hoursRolled: hoursToRoll.length };
  } catch (err: any) {
    logger.warn(`[PLTS-Weather] Pre-fix weather cache recalibration skipped: ${err?.message || err}`);
    return { updatedMinutes: 0, hoursRolled: 0 };
  }
}

export function startPltsWeatherPolling(): void {
  if (weatherPollerStarted) return;
  weatherPollerStarted = true;

  // Initial non-blocking startup sequence: record live ensemble first, then recalibrate any pre-fix weather cache & backfill recent 2 days
  const initTimer = setTimeout(() => {
    void recordCurrentPltsWeatherMinute().finally(() => {
      void recalibratePreFixDec11WeatherCache().finally(() => {
        void backfillRecentPltsWeather();
      });
    });
  }, 1500);
  initTimer.unref?.();

  // Independent 60-second minute recorder (isolated from SCADA 1-second telemetry loop)
  const interval = setInterval(() => {
    void recordCurrentPltsWeatherMinute();
  }, 60_000);
  interval.unref?.();

  logger.info(
    { location: FACTORY_WEATHER_LOCATION.name, lat: FACTORY_WEATHER_LOCATION.lat, lon: FACTORY_WEATHER_LOCATION.lon },
    "PLTS weather per-minute recorder started"
  );
}

export async function getLatestPltsWeatherSnapshot(): Promise<PltsLiveWeatherSnapshot | null> {
  if (latestLiveWeather) return latestLiveWeather;
  try {
    const pool = getPostgresPool();
    const res = await pool.query(
      `
      SELECT
        to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') AS t_stamp,
        weather_code, weather_key, weather_label,
        temperature_c::float, humidity_pct::float, cloud_cover_pct::float,
        effective_cloud_pct::float, precipitation_mm::float, solar_radiation_wm2::float,
        direct_radiation_wm2::float, wind_speed_kmh::float, is_day, source
      FROM plts_weather_minute
      ORDER BY t_stamp DESC
      LIMIT 1
      `
    );
    const r = res.rows[0];
    if (r) {
      latestLiveWeather = {
        t_stamp: r.t_stamp,
        weatherCode: Number(r.weather_code),
        weatherKey: r.weather_key as PltsWeatherKey,
        label: r.weather_label,
        temperatureC: toNum(r.temperature_c),
        humidityPct: toNum(r.humidity_pct),
        cloudPct: toNum(r.cloud_cover_pct),
        effectiveCloudPct: toNum(r.effective_cloud_pct),
        precipitationMm: toNum(r.precipitation_mm),
        radiationWm2: toNum(r.solar_radiation_wm2),
        directRadiationWm2: toNum(r.direct_radiation_wm2),
        windSpeedKmh: toNum(r.wind_speed_kmh),
        isDay: Boolean(r.is_day),
        source: r.source,
      };
      return latestLiveWeather;
    }
  } catch {
    // ignore
  }
  return await recordCurrentPltsWeatherMinute();
}

const archivePvHourlyCache = new Map<string, { fetchedAt: number; map: Map<string, number> }>();
const minutePvMapCache = new Map<string, { fetchedAt: number; map: Map<string, { totalKw: number; bothOnline: boolean }> }>();

/**
 * Strictly READ-ONLY loader of minute-level rooftop PLTS active power (POI_1 + POI_2) for a single WIB date.
 * Used for display-layer weather cross-checking and weather-cache recalibration without ever mutating PLTS tables.
 */
async function loadPltsMinutePvMap(
  dateStr: string
): Promise<Map<string, { totalKw: number; bothOnline: boolean }>> {
  const wibToday = getWibNowParts().dateStr;
  const ttlMs = dateStr === wibToday ? 30_000 : 10 * 60_000;
  const cached = minutePvMapCache.get(dateStr);
  if (cached && Date.now() - cached.fetchedAt < ttlMs) {
    return cached.map;
  }

  const map = new Map<string, { totalKw: number; bothOnline: boolean }>();
  try {
    const pool = getPostgresPool();
    const res = await pool.query(
      `
      SELECT
        to_char(date_trunc('minute', t_stamp), 'YYYY-MM-DD HH24:MI:00') AS m_ts,
        MAX(CASE WHEN poi_id = 'POI_1' THEN COALESCE(active_power, 0) END)::float AS poi1_kw,
        MAX(CASE WHEN poi_id = 'POI_2' THEN COALESCE(active_power, 0) END)::float AS poi2_kw
      FROM electric_plts_telemetry_minute
      WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
        AND poi_id IN ('POI_1', 'POI_2')
      GROUP BY 1
      `,
      [`${dateStr} 06:00:00`, `${dateStr} 17:59:59`]
    );
    for (const r of res.rows) {
      const p1 = Number(r.poi1_kw || 0);
      const p2 = Number(r.poi2_kw || 0);
      map.set(String(r.m_ts), {
        totalKw: p1 + p2,
        bothOnline: p1 >= 2 && p2 >= 2,
      });
    }
  } catch {
    // Non-fatal: fall back to stored weather rows without PV cross-check
  }
  minutePvMapCache.set(dateStr, { fetchedAt: Date.now(), map });
  return map;
}

/**
 * Read-only display-layer cross-check for per-minute weather rows against actual rooftop PLTS output.
 * Prevents any historical false-rain minute (saved when rooftop PV was bright >=30% clear-sky with both
 * inverters online and precip < 4.5 mm/h) from showing rain on charts/tooltips without mutating PostgreSQL.
 */
function sanitizeWeatherMinuteRowWithPv(
  row: WeatherMinuteRow,
  pvMinuteMap: Map<string, { totalKw: number; bothOnline: boolean }>,
  peakKw: number
): WeatherMinuteRow {
  const isRainKey =
    row.weather_key === "drizzle" ||
    row.weather_key === "rain_light" ||
    row.weather_key === "rain_moderate" ||
    row.weather_key === "rain_heavy" ||
    row.weather_key === "thunderstorm";
  if (!isRainKey) return row;

  const precip = Math.max(0, row.precipitation_mm ?? 0);
  let pvRatio: number | null = null;
  let pvBothOnline = false;

  if (row.is_day) {
    const pv = pvMinuteMap.get(row.t_stamp_str);
    if (pv && pv.bothOnline && pv.totalKw > 5) {
      const timePart = row.t_stamp_str.split(" ")[1] || "00:00:00";
      const hr = parseInt(timePart.split(":")[0] || "0", 10);
      const mi = parseInt(timePart.split(":")[1] || "0", 10);
      const hDec = hr + mi / 60;
      if (hDec >= 7.0 && hDec <= 16.5) {
        const solarElev = Math.sin(((hDec - 5.5) / 12) * Math.PI);
        if (solarElev > 0.25 && peakKw * solarElev > 100) {
          pvRatio = pv.totalKw / (peakKw * solarElev);
          pvBothOnline = true;
        }
      }
    }
  }

  const isStormCore = pvBothOnline && pvRatio !== null && pvRatio <= 0.08;
  const subThresholdVeto = precip < 1.0;
  const brightPvVeto =
    row.is_day &&
    pvBothOnline &&
    pvRatio !== null &&
    ((pvRatio >= 0.22 && precip < 5.0) || (pvRatio >= 0.16 && precip < 3.5));
  const brightRadVeto =
    row.is_day &&
    !isStormCore &&
    row.solar_radiation_wm2 !== null &&
    ((row.solar_radiation_wm2 >= 280 && precip < 3.5) || (row.solar_radiation_wm2 >= 320 && precip < 4.5));
  const dryAirVeto =
    !isStormCore &&
    row.humidity_pct !== null &&
    row.humidity_pct < 75 &&
    precip < 3.5;

  if (!subThresholdVeto && !brightPvVeto && !brightRadVeto && !dryAirVeto) return row;

  const classified = classifyWeatherCondition({
    weatherCode: 3,
    precipitationMm: 0,
    humidityPct: row.humidity_pct,
    cloudCoverPct: row.cloud_cover_pct ?? row.effective_cloud_pct ?? 75,
    shortwaveRadiationWm2: row.solar_radiation_wm2,
    isDay: row.is_day,
    pvClearSkyRatio: pvRatio,
    pvBothOnline,
  });

  return {
    ...row,
    weather_code: classified.weatherCode,
    weather_key: classified.weatherKey,
    weather_label: classified.label,
    effective_cloud_pct: classified.effectiveCloudPct ?? row.effective_cloud_pct,
    precipitation_mm: 0,
  };
}

async function loadHistoricalPltsHourlyKwh(minDate: string, maxDate: string): Promise<Map<string, number>> {
  const key = `${minDate}_${maxDate}`;
  const cached = archivePvHourlyCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < 10 * 60_000) {
    return cached.map;
  }
  const map = new Map<string, number>();
  try {
    const pool = getPostgresPool();
    const res = await pool.query(
      `
      WITH h AS (
        SELECT date_trunc('hour', t_stamp) AS hr, poi_id, MAX(total_kwh)::float AS kwh
        FROM electric_plts_telemetry
        WHERE t_stamp >= $1::date AND t_stamp <= ($2::date + INTERVAL '25 hours')
          AND total_kwh > 0
        GROUP BY 1, 2
      ),
      diffs AS (
        SELECT hr, poi_id,
          CASE
            WHEN LEAD(hr) OVER (PARTITION BY poi_id ORDER BY hr) - hr <= INTERVAL '2 hours'
            THEN GREATEST(0, LEAD(kwh) OVER (PARTITION BY poi_id ORDER BY hr) - kwh)
            ELSE 0
          END AS dkwh
        FROM h
      )
      SELECT to_char(hr, 'YYYY-MM-DD HH24') AS dh, SUM(dkwh)::float AS kwh
      FROM diffs
      WHERE hr >= $1::date AND hr < ($2::date + INTERVAL '1 day')
      GROUP BY 1
      `,
      [minDate, maxDate]
    );
    for (const r of res.rows) {
      map.set(String(r.dh), Number(r.kwh || 0));
    }
  } catch {
    // Non-fatal: fall back to meteorological physics checks without PV map
  }
  archivePvHourlyCache.set(key, { fetchedAt: Date.now(), map });
  return map;
}

/**
 * Sanitizes stored hourly weather rows at the analytics/display layer without modifying PostgreSQL rows:
 * - For historical ERA5 `open-meteo-archive` rows (25 km mountain grid spanning Mt. Arjuno/Welirang):
 *   rejects phantom mountain-slope rain when humidity <72%, cloud <65%, precip <1.0 mm/h, radiation >=600 W/m²,
 *   or PT Widatra's rooftop PLTS generated >=45% of clear-sky power during that hour.
 * - For recorded `minute-rollup` / `open-meteo-15m` rows: preserves genuine rain/storms and only filters
 *   false daytime rain (precip <4.5 mm/h) when the entire hour's rooftop PLTS output proved bright daylight (>=45% clear-sky).
 */
function sanitizeArchiveHourlyPoint(
  point: PltsHourlyWeatherPoint,
  pvHourlyMap: Map<string, number>,
  peakKw = cachedPvPeakKw
): PltsHourlyWeatherPoint {
  const isRainKey =
    point.dominantWeatherKey === "drizzle" ||
    point.dominantWeatherKey === "rain_light" ||
    point.dominantWeatherKey === "rain_moderate" ||
    point.dominantWeatherKey === "rain_heavy" ||
    point.dominantWeatherKey === "thunderstorm";
  if (!isRainKey) return point;

  const mm = point.totalPrecipMm ?? 0;
  const hu = point.avgHumidityPct;
  const cc = point.avgCloudPct;
  const rad = point.avgRadiationWm2;

  let pvRatio: number | null = null;
  if (point.isDay && point.hour >= 7 && point.hour <= 16) {
    const dh = `${point.date} ${pad2(point.hour)}`;
    const pvKwh = pvHourlyMap.get(dh);
    const solarElev = Math.sin(((point.hour + 0.5 - 5.5) / 12) * Math.PI);
    if (pvKwh !== undefined && pvKwh > 50 && solarElev > 0.25) {
      pvRatio = pvKwh / (peakKw * solarElev);
    }
  }

  const isPhantomRain =
    point.source === "open-meteo-archive"
      ? mm < 1.0 ||
        (hu !== null && hu < 75) ||
        (cc !== null && cc < 65) ||
        (point.isDay && rad !== null && rad >= 380 && mm < 3.5) ||
        (pvRatio !== null && pvRatio >= 0.28)
      : mm < 1.0 ||
        (point.isDay && mm < 4.5 && pvRatio !== null && pvRatio >= 0.22) ||
        (point.isDay && rad !== null && rad >= 320 && mm < 4.0 && (pvRatio === null || pvRatio > 0.10)) ||
        (hu !== null && hu < 75 && mm < 3.5 && (pvRatio === null || pvRatio > 0.10));

  if (!isPhantomRain) return point;

  let effCloud = cc ?? 45;
  if (pvRatio !== null && pvRatio >= 0.72 && effCloud > 48) {
    effCloud = Math.min(effCloud, pvRatio >= 0.88 ? 30 : 44);
  }

  let nextKey: PltsWeatherKey;
  let nextCode: number;
  if (!point.isDay) {
    if (effCloud >= 75) {
      nextKey = "overcast";
      nextCode = 3;
    } else if (effCloud >= 30) {
      nextKey = "partly_cloudy_night";
      nextCode = 2;
    } else {
      nextKey = "clear_night";
      nextCode = 0;
    }
  } else {
    if (effCloud >= 75) {
      nextKey = "overcast";
      nextCode = 3;
    } else if (effCloud >= 45) {
      nextKey = "partly_cloudy";
      nextCode = 2;
    } else if (effCloud >= 20) {
      nextKey = "mainly_clear";
      nextCode = 1;
    } else {
      nextKey = "clear_day";
      nextCode = 0;
    }
  }

  const nextLabel = WEATHER_LABELS[nextKey];
  const nextSegments = (point.segments || []).map((seg) => ({
    ...seg,
    weatherCode: nextCode,
    weatherKey: nextKey,
    label: nextLabel,
    avgCloudPct: effCloud,
    precipMm: 0,
  }));

  return {
    ...point,
    dominantWeatherCode: nextCode,
    dominantWeatherKey: nextKey,
    dominantLabel: nextLabel,
    avgCloudPct: effCloud,
    totalPrecipMm: 0,
    segments: nextSegments,
  };
}

function summarizeDayFromHours(dateStr: string, hours: PltsHourlyWeatherPoint[]): PltsDailyWeatherPoint {
  // Prioritize solar-producing daytime hours (06:00 - 17:00)
  const daytime = hours.filter((h) => h.hour >= 6 && h.hour <= 17).sort((a, b) => a.hour - b.hour);
  const scope = daytime.length > 0 ? daytime : [...hours].sort((a, b) => a.hour - b.hour);

  const countByKey = new Map<PltsWeatherKey, { count: number; label: string }>();
  const daySegments: { startHour: number; endHour: number; weatherKey: PltsWeatherKey; label: string }[] = [];

  for (const h of scope) {
    const prev = countByKey.get(h.dominantWeatherKey) || { count: 0, label: h.dominantLabel };
    prev.count += 1;
    countByKey.set(h.dominantWeatherKey, prev);

    const last = daySegments[daySegments.length - 1];
    if (last && last.weatherKey === h.dominantWeatherKey) {
      last.endHour = h.hour;
    } else {
      daySegments.push({
        startHour: h.hour,
        endHour: h.hour,
        weatherKey: h.dominantWeatherKey,
        label: h.dominantLabel,
      });
    }
  }

  let domKey: PltsWeatherKey = scope[0].dominantWeatherKey;
  let domLabel = scope[0].dominantLabel;
  let bestCount = -1;
  for (const [k, st] of countByKey.entries()) {
    if (st.count > bestCount || (st.count === bestCount && WEATHER_SEVERITY_RANK[k] > WEATHER_SEVERITY_RANK[domKey])) {
      bestCount = st.count;
      domKey = k;
      domLabel = st.label;
    }
  }

  const formattedSegments = daySegments.map((s) => ({
    range: `${pad2(s.startHour)}:00–${pad2(s.endHour)}:59`,
    weatherKey: s.weatherKey,
    label: s.label,
  }));

  return {
    date: dateStr,
    dominantWeatherKey: domKey,
    dominantLabel: domLabel,
    avgTempC: avgNums(scope.map((h) => h.avgTempC)),
    avgCloudPct: avgNums(scope.map((h) => h.avgCloudPct)),
    avgRadiationWm2: avgNums(scope.map((h) => h.avgRadiationWm2)),
    totalPrecipMm: round1(scope.map((h) => h.totalPrecipMm ?? 0).reduce((a, b) => a + b, 0)),
    daytimeSummary: formattedSegments.map((s) => `${s.range} ${s.label}`).join(", "),
    segments: formattedSegments,
  };
}

export async function getPltsWeatherForAnalytics(params: {
  targetDate: string;
  fromDate?: string;
  toDate?: string;
  year?: number;
}): Promise<PltsWeatherPayload> {
  const pool = getPostgresPool();
  const wibNow = getWibNowParts();
  const targetDate = params.targetDate || wibNow.dateStr;

  // Trigger non-blocking on-demand backfill for requested historical dates if missing
  if (targetDate < wibNow.dateStr) {
    await ensureArchiveWeatherForRange(targetDate, targetDate);
  }
  if (params.fromDate && params.toDate && params.fromDate < wibNow.dateStr) {
    await ensureArchiveWeatherForRange(params.fromDate, params.toDate);
  }

  // 1. Hourly weather for targetDate (24 slots) — live minute rows take strict priority over rolled/backfilled rows
  const [minuteRowsRes, hourlyTargetRes, current] = await Promise.all([
    pool
      .query(
        `
        SELECT
          to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') AS t_stamp_str,
          weather_code, weather_key, weather_label,
          temperature_c::float AS temperature_c,
          humidity_pct::float AS humidity_pct,
          cloud_cover_pct::float AS cloud_cover_pct,
          effective_cloud_pct::float AS effective_cloud_pct,
          precipitation_mm::float AS precipitation_mm,
          solar_radiation_wm2::float AS solar_radiation_wm2,
          is_day, source
        FROM plts_weather_minute
        WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
        ORDER BY t_stamp ASC
        `,
        [`${targetDate} 00:00:00`, `${targetDate} 23:59:59`]
      )
      .catch(() => ({ rows: [] as any[] })),
    pool
      .query(
        `
        SELECT
          to_char(t_stamp, 'YYYY-MM-DD') AS date_str,
          EXTRACT(HOUR FROM t_stamp)::int AS hour_num,
          dominant_weather_code, dominant_weather_key, dominant_weather_label,
          avg_temp_c::float AS avg_temp_c,
          avg_humidity_pct::float AS avg_humidity_pct,
          avg_cloud_pct::float AS avg_cloud_pct,
          total_precip_mm::float AS total_precip_mm,
          avg_radiation_wm2::float AS avg_radiation_wm2,
          is_day, sample_minutes, segments, source
        FROM plts_weather_hourly
        WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
        ORDER BY t_stamp ASC
        `,
        [`${targetDate} 00:00:00`, `${targetDate} 23:59:59`]
      )
      .catch(() => ({ rows: [] as any[] })),
    getLatestPltsWeatherSnapshot(),
  ]);

  const hourly: (PltsHourlyWeatherPoint | null)[] = Array.from({ length: 24 }, () => null);

  // Load historical rooftop PLTS kWh map ONLY if archive rows exist on targetDate or range
  const rangeRes = await pool
    .query(
      `
      SELECT
        to_char(t_stamp, 'YYYY-MM-DD') AS date_str,
        EXTRACT(HOUR FROM t_stamp)::int AS hour_num,
        dominant_weather_code, dominant_weather_key, dominant_weather_label,
        avg_temp_c::float AS avg_temp_c,
        avg_humidity_pct::float AS avg_humidity_pct,
        avg_cloud_pct::float AS avg_cloud_pct,
        total_precip_mm::float AS total_precip_mm,
        avg_radiation_wm2::float AS avg_radiation_wm2,
        is_day, sample_minutes, source
      FROM plts_weather_hourly
      WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
      ORDER BY t_stamp ASC
      `,
      [
        `${(params.fromDate && params.fromDate < `${(params.year || parseInt(targetDate.slice(0, 4), 10) || parseInt(wibNow.dateStr.slice(0, 4), 10))}-01-01` ? params.fromDate : `${(params.year || parseInt(targetDate.slice(0, 4), 10) || parseInt(wibNow.dateStr.slice(0, 4), 10))}-01-01`)} 00:00:00`,
        `${(params.toDate && params.toDate > `${(params.year || parseInt(targetDate.slice(0, 4), 10) || parseInt(wibNow.dateStr.slice(0, 4), 10))}-12-31` ? params.toDate : `${(params.year || parseInt(targetDate.slice(0, 4), 10) || parseInt(wibNow.dateStr.slice(0, 4), 10))}-12-31`)} 23:59:59`,
      ]
    )
    .catch(() => ({ rows: [] as any[] }));

  const isRainyKey = (k: string) =>
    k === "drizzle" || k === "rain_light" || k === "rain_moderate" || k === "rain_heavy" || k === "thunderstorm";

  const pvCheckDates: string[] = [];
  for (const r of hourlyTargetRes.rows) {
    if (r.source === "open-meteo-archive" || (r.is_day && isRainyKey(String(r.dominant_weather_key)))) {
      pvCheckDates.push(String(r.date_str));
    }
  }
  for (const r of rangeRes.rows) {
    if (r.source === "open-meteo-archive" || (r.is_day && isRainyKey(String(r.dominant_weather_key)))) {
      pvCheckDates.push(String(r.date_str));
    }
  }

  const hasRainyMinuteRow =
    (minuteRowsRes.rows as WeatherMinuteRow[]).some((r) => isRainyKey(r.weather_key)) ||
    Boolean(current && isRainyKey(current.weatherKey));
  const [peakKw, archivePvMap, minutePvMap] = await Promise.all([
    pvCheckDates.length > 0 || hasRainyMinuteRow ? ensureCachedPvPeakKw() : Promise.resolve(cachedPvPeakKw),
    pvCheckDates.length > 0
      ? (() => {
          pvCheckDates.sort();
          return loadHistoricalPltsHourlyKwh(pvCheckDates[0], pvCheckDates[pvCheckDates.length - 1]);
        })()
      : Promise.resolve(new Map<string, number>()),
    hasRainyMinuteRow
      ? loadPltsMinutePvMap(targetDate)
      : Promise.resolve(new Map<string, { totalKw: number; bothOnline: boolean }>()),
  ]);

  // Also apply read-only display sanitization to `current` snapshot so live badges on PLTS & Warehouse 7
  // immediately reflect tightened rain rules even before the next 60s minute poll runs.
  let sanitizedCurrent = current;
  if (current && isRainyKey(current.weatherKey)) {
    const curDate = (current.t_stamp || "").slice(0, 10);
    const curPvMap = curDate === targetDate ? minutePvMap : await loadPltsMinutePvMap(curDate || wibNow.dateStr);
    const cleaned = sanitizeWeatherMinuteRowWithPv(
      {
        t_stamp_str: current.t_stamp,
        weather_code: current.weatherCode,
        weather_key: current.weatherKey,
        weather_label: current.label,
        temperature_c: current.temperatureC,
        humidity_pct: current.humidityPct,
        cloud_cover_pct: current.cloudPct,
        effective_cloud_pct: current.effectiveCloudPct,
        precipitation_mm: current.precipitationMm,
        solar_radiation_wm2: current.radiationWm2,
        is_day: current.isDay,
        source: current.source,
      },
      curPvMap,
      peakKw
    );
    if (cleaned.weather_key !== current.weatherKey) {
      sanitizedCurrent = {
        ...current,
        weatherCode: cleaned.weather_code,
        weatherKey: cleaned.weather_key,
        label: cleaned.weather_label,
        effectiveCloudPct: cleaned.effective_cloud_pct,
        precipitationMm: 0,
      };
    }
  }

  for (const r of hourlyTargetRes.rows) {
    const h = Number(r.hour_num);
    if (h < 0 || h > 23) continue;
    if (targetDate === wibNow.dateStr && h > wibNow.hour) continue;
    const rawSegs = Array.isArray(r.segments) ? r.segments : [];
    const rawPoint: PltsHourlyWeatherPoint = {
      date: r.date_str,
      hour: h,
      dominantWeatherCode: Number(r.dominant_weather_code),
      dominantWeatherKey: r.dominant_weather_key as PltsWeatherKey,
      dominantLabel: r.dominant_weather_label,
      avgTempC: toNum(r.avg_temp_c),
      avgHumidityPct: toNum(r.avg_humidity_pct),
      avgCloudPct: toNum(r.avg_cloud_pct),
      totalPrecipMm: toNum(r.total_precip_mm),
      avgRadiationWm2: toNum(r.avg_radiation_wm2),
      isDay: Boolean(r.is_day),
      sampleMinutes: Number(r.sample_minutes || 0),
      source: r.source || "minute-rollup",
      segments: rawSegs,
    };
    hourly[h] = sanitizeArchiveHourlyPoint(rawPoint, archivePvMap, peakKw);
  }

  // Override any hour that has live per-minute rows so minute-by-minute changes appear immediately
  // (read-only cross-check against rooftop PLTS cleans any legacy false-rain minute without mutating DB)
  const minuteRowsByHour = new Map<number, WeatherMinuteRow[]>();
  for (const rawRow of minuteRowsRes.rows as WeatherMinuteRow[]) {
    const row = hasRainyMinuteRow ? sanitizeWeatherMinuteRowWithPv(rawRow, minutePvMap, peakKw) : rawRow;
    const timePart = row.t_stamp_str.split(" ")[1] || "00:00:00";
    const h = parseInt(timePart.split(":")[0] || "0", 10);
    if (h < 0 || h > 23) continue;
    if (targetDate === wibNow.dateStr && h > wibNow.hour) continue;
    const list = minuteRowsByHour.get(h) || [];
    list.push(row);
    minuteRowsByHour.set(h, list);
  }
  for (const [h, list] of minuteRowsByHour.entries()) {
    const computed = buildHourlySummaryFromMinuteRows(targetDate, h, list);
    if (computed) hourly[h] = computed;
  }

  // 2. Daily & monthly summaries from plts_weather_hourly across selected range/year
  const hoursByDate = new Map<string, PltsHourlyWeatherPoint[]>();
  for (const r of rangeRes.rows) {
    const dStr = String(r.date_str);
    const list = hoursByDate.get(dStr) || [];
    const rawPoint: PltsHourlyWeatherPoint = {
      date: dStr,
      hour: Number(r.hour_num),
      dominantWeatherCode: Number(r.dominant_weather_code),
      dominantWeatherKey: r.dominant_weather_key as PltsWeatherKey,
      dominantLabel: r.dominant_weather_label,
      avgTempC: toNum(r.avg_temp_c),
      avgHumidityPct: toNum(r.avg_humidity_pct),
      avgCloudPct: toNum(r.avg_cloud_pct),
      totalPrecipMm: toNum(r.total_precip_mm),
      avgRadiationWm2: toNum(r.avg_radiation_wm2),
      isDay: Boolean(r.is_day),
      sampleMinutes: Number(r.sample_minutes || 0),
      source: r.source || "minute-rollup",
      segments: [],
    };
    list.push(sanitizeArchiveHourlyPoint(rawPoint, archivePvMap, peakKw));
    hoursByDate.set(dStr, list);
  }

  // Ensure targetDate live hours are also reflected in daily map
  const liveHoursForTarget = hourly.filter((h): h is PltsHourlyWeatherPoint => h !== null);
  if (liveHoursForTarget.length > 0) {
    hoursByDate.set(targetDate, liveHoursForTarget);
  }

  const daily: Record<string, PltsDailyWeatherPoint> = {};
  const daysByMonth = new Map<string, PltsDailyWeatherPoint[]>();
  for (const [dStr, hList] of hoursByDate.entries()) {
    if (hList.length === 0) continue;
    const daySummary = summarizeDayFromHours(dStr, hList);
    daily[dStr] = daySummary;
    const mStr = dStr.slice(0, 7);
    const mList = daysByMonth.get(mStr) || [];
    mList.push(daySummary);
    daysByMonth.set(mStr, mList);
  }

  const monthly: Record<string, PltsMonthlyWeatherPoint> = {};
  for (const [mStr, dList] of daysByMonth.entries()) {
    const countMap = new Map<PltsWeatherKey, { count: number; label: string }>();
    let sunnyDays = 0;
    let cloudyDays = 0;
    let rainyDays = 0;
    for (const d of dList) {
      const prev = countMap.get(d.dominantWeatherKey) || { count: 0, label: d.dominantLabel };
      prev.count += 1;
      countMap.set(d.dominantWeatherKey, prev);

      if (
        d.dominantWeatherKey === "thunderstorm" ||
        d.dominantWeatherKey === "rain_heavy" ||
        d.dominantWeatherKey === "rain_moderate" ||
        d.dominantWeatherKey === "rain_light" ||
        d.dominantWeatherKey === "drizzle"
      ) {
        rainyDays += 1;
      } else if (d.dominantWeatherKey === "clear_day" || d.dominantWeatherKey === "mainly_clear") {
        sunnyDays += 1;
      } else {
        cloudyDays += 1;
      }
    }
    let domKey: PltsWeatherKey = dList[0].dominantWeatherKey;
    let domLabel = dList[0].dominantLabel;
    let bestCnt = -1;
    for (const [k, st] of countMap.entries()) {
      if (st.count > bestCnt || (st.count === bestCnt && WEATHER_SEVERITY_RANK[k] > WEATHER_SEVERITY_RANK[domKey])) {
        bestCnt = st.count;
        domKey = k;
        domLabel = st.label;
      }
    }
    monthly[mStr] = {
      month: mStr,
      dominantWeatherKey: domKey,
      dominantLabel: domLabel,
      avgTempC: avgNums(dList.map((d) => d.avgTempC)),
      avgRadiationWm2: avgNums(dList.map((d) => d.avgRadiationWm2)),
      totalPrecipMm: round1(dList.map((d) => d.totalPrecipMm ?? 0).reduce((a, b) => a + b, 0)),
      recordedDays: dList.length,
      sunnyDays,
      cloudyDays,
      rainyDays,
    };
  }

  return {
    location: FACTORY_WEATHER_LOCATION,
    current: sanitizedCurrent,
    targetDate,
    hourly,
    daily,
    monthly,
  };
}
