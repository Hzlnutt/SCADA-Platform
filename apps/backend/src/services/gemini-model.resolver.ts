import crypto from "crypto";
import { logger } from "../config/logger.config";

/**
 * Curated fallback list used ONLY if Google's live `GET /v1beta/models` discovery call
 * temporarily fails due to network hiccups. Ordered from newest/broadest Flash aliases
 * down to legacy models.
 */
const STATIC_FALLBACK_VISION_MODELS = [
  "gemini-flash-latest",
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
  "gemini-3-flash-preview",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-2.0-flash"
];

const MODEL_CACHE_TTL_MS = 10 * 60_000;
const MODEL_LIST_TIMEOUT_MS = 10_000;
const DEFAULT_GENERATE_TIMEOUT_MS = 55_000;
const MAX_MODEL_ATTEMPTS = 12;

const EXCLUDED_MODEL_RE =
  /(embedding|aqa|imagen|veo|tts|audio|live|robotics|computer-use|deep-research|gemma|learnlm|nano|bisect|customtools)/i;
const IMAGE_GEN_MODEL_RE = /(?:^|-)image(?:-|$)/i;

interface DiscoveredCacheEntry {
  models: string[];
  fetchedAt: number;
}

const discoveredModelsCache = new Map<string, DiscoveredCacheEntry>();
const lastWorkingModelCache = new Map<string, string>();
const rateLimitedUntilCache = new Map<string, number>();

export class GeminiAuthError extends Error {
  public readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "GeminiAuthError";
    this.status = status;
  }
}

function keyFingerprint(apiKey: string): string {
  return crypto.createHash("sha256").update(apiKey.trim()).digest("hex").slice(0, 16);
}

function normalizeModelId(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^models\//i, "");
}

function getEnvPreferredModel(): string {
  return normalizeModelId(process.env.GEMINI_MODEL || "");
}

/**
 * Scores eligible `generateContent` Gemini models for vision + structured JSON OCR tasks.
 * Prefers stable Flash (highest version first), then `gemini-flash-latest`, then stable
 * Flash-Lite, then preview Flash, then Pro models.
 */
export function scoreGeminiVisionModel(modelId: string): number {
  const id = modelId.toLowerCase();
  const verMatch = id.match(/^gemini-(\d+)(?:\.(\d+))?/);
  const major = verMatch ? Number(verMatch[1]) : 0;
  const minor = verMatch && verMatch[2] ? Number(verMatch[2]) : 0;
  const verScore = major * 100 + minor * 10;

  const isFlash = /(?:^|-)flash(?:-|$)/.test(id);
  const isLite = /(?:^|-)lite(?:-|$)/.test(id);
  const isPro = /(?:^|-)pro(?:-|$)/.test(id);
  const isPreviewOrExp = /(?:^|-)(?:preview|exp|experimental)(?:-|$)/.test(id);
  const isLatestAlias = /-latest$/.test(id);
  const hasPinnedSnapshot = /-(?:\d{3,4}|\d{2}-\d{4}|\d{4}-\d{2})$/.test(id);
  const snapshotPenalty = hasPinnedSnapshot ? 25 : 0;

  if (isFlash && !isLite && !isPreviewOrExp && !isLatestAlias) {
    return 5000 + verScore - snapshotPenalty;
  }
  if (isFlash && isLite && !isPreviewOrExp && !isLatestAlias) {
    // High priority for Flash-Lite models (separate, much larger Free Tier daily quota + very fast OCR)
    return 4950 + verScore - snapshotPenalty;
  }
  if (id === "gemini-flash-lite-latest") {
    return 4850;
  }
  if (id === "gemini-flash-latest") {
    return 4800;
  }
  if (isFlash && isPreviewOrExp) {
    return 3800 + verScore - (isLite ? 20 : 0) - snapshotPenalty;
  }
  if (isPro && !isPreviewOrExp && !isLatestAlias) {
    return 3000 + verScore - snapshotPenalty;
  }
  if (id === "gemini-pro-latest") {
    return 2900;
  }
  if (isPro && isPreviewOrExp) {
    return 2400 + verScore - snapshotPenalty;
  }
  return 1500 + verScore - snapshotPenalty;
}

function isEligibleVisionModel(modelId: string): boolean {
  const id = normalizeModelId(modelId);
  if (!id || !/^gemini-/i.test(id)) return false;
  if (EXCLUDED_MODEL_RE.test(id)) return false;
  if (IMAGE_GEN_MODEL_RE.test(id)) return false;
  return true;
}

function extractGoogleErrorDetail(errText: string, statusText: string): {
  message: string;
  reason: string;
} {
  try {
    const parsed = JSON.parse(errText);
    const err = parsed?.error;
    const message = typeof err?.message === "string" && err.message.trim() ? err.message.trim() : statusText;
    const details = Array.isArray(err?.details) ? err.details : [];
    const reason =
      String(details.find((d: any) => typeof d?.reason === "string")?.reason || err?.status || "").trim();
    return { message, reason };
  } catch {
    const compact = String(errText || "").replace(/\s+/g, " ").trim().slice(0, 260);
    return { message: compact || statusText || "Unknown Gemini API error", reason: "" };
  }
}

function isApiKeyAuthError(status: number, message: string, reason: string): boolean {
  const combined = `${reason} ${message}`;
  if (status === 401) return true;
  if (status === 400 && /API_KEY_INVALID|API key not valid|invalid api key|API key expired/i.test(combined)) {
    return true;
  }
  if (
    status === 403 &&
    /API_KEY|PERMISSION_DENIED|unregistered callers|API has not been used|disabled/i.test(combined)
  ) {
    return true;
  }
  return false;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Queries Google's `GET /v1beta/models` for the provided API key and returns all eligible
 * multimodal `generateContent` Gemini models ranked from best Flash model downward.
 */
export async function discoverGeminiVisionModels(
  apiKey: string,
  forceRefresh = false
): Promise<string[]> {
  const trimmed = apiKey.trim();
  if (!trimmed) return [];

  const fp = keyFingerprint(trimmed);
  const cached = discoveredModelsCache.get(fp);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS) {
    return cached.models;
  }

  const listUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(trimmed)}&pageSize=100`;
  const resp = await fetchWithTimeout(listUrl, { method: "GET" }, MODEL_LIST_TIMEOUT_MS);

  if (!resp.ok) {
    const errText = await resp.text();
    const { message, reason } = extractGoogleErrorDetail(errText, resp.statusText);
    if (isApiKeyAuthError(resp.status, message, reason)) {
      throw new GeminiAuthError(
        `Gemini API Key tidak valid atau tidak memiliki izin akses API (${resp.status}): ${message}`,
        resp.status
      );
    }
    throw new Error(`Gagal memuat daftar model Gemini (${resp.status}): ${message}`);
  }

  const data = (await resp.json()) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  };

  const rawList = Array.isArray(data?.models) ? data.models : [];
  const eligible = rawList
    .filter((m) => {
      const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      return methods.includes("generateContent");
    })
    .map((m) => normalizeModelId(m?.name || ""))
    .filter(isEligibleVisionModel);

  const uniqueRanked = Array.from(new Set(eligible)).sort((a, b) => {
    const diff = scoreGeminiVisionModel(b) - scoreGeminiVisionModel(a);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  discoveredModelsCache.set(fp, { models: uniqueRanked, fetchedAt: Date.now() });
  return uniqueRanked;
}

export function clearGeminiModelCache(apiKey?: string): void {
  if (apiKey && apiKey.trim()) {
    const fp = keyFingerprint(apiKey);
    discoveredModelsCache.delete(fp);
    lastWorkingModelCache.delete(fp);
    for (const k of rateLimitedUntilCache.keys()) {
      if (k.startsWith(`${fp}:`)) rateLimitedUntilCache.delete(k);
    }
  } else {
    discoveredModelsCache.clear();
    lastWorkingModelCache.clear();
    rateLimitedUntilCache.clear();
  }
}

function markModelRateLimited(fp: string, model: string, message: string): void {
  const isDailyLimit = /per\s*day|daily|retry in\s+\d+h/i.test(message);
  const cooldownMs = isDailyLimit ? 15 * 60_000 : 60_000;
  rateLimitedUntilCache.set(`${fp}:${model}`, Date.now() + cooldownMs);
  if (lastWorkingModelCache.get(fp) === model) {
    lastWorkingModelCache.delete(fp);
  }
}

function isModelOnRateLimitCooldown(fp: string, model: string): boolean {
  const until = rateLimitedUntilCache.get(`${fp}:${model}`);
  if (!until) return false;
  if (Date.now() >= until) {
    rateLimitedUntilCache.delete(`${fp}:${model}`);
    return false;
  }
  return true;
}

/**
 * Returns the best known active Gemini model name for UI status badges (without making a slow call
 * if already cached, or using a quick discovery if available).
 */
export async function getActiveGeminiModelLabel(
  apiKey: string,
  allowNetworkDiscovery = false
): Promise<string> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return getEnvPreferredModel() || "Auto (Gemini Flash)";
  }

  const fp = keyFingerprint(trimmed);
  const working = lastWorkingModelCache.get(fp);
  if (working) return working;

  const envPref = getEnvPreferredModel();
  const cached = discoveredModelsCache.get(fp);
  if (cached && cached.models.length > 0) {
    if (envPref && cached.models.includes(envPref)) return envPref;
    return cached.models[0];
  }

  if (allowNetworkDiscovery) {
    try {
      const discovered = await discoverGeminiVisionModels(trimmed, false);
      if (discovered.length > 0) {
        if (envPref && discovered.includes(envPref)) return envPref;
        return discovered[0];
      }
    } catch {
      // Keep non-blocking fallback label on transient errors
    }
  }

  return envPref || "Auto (Gemini Flash)";
}

async function resolveCandidateModels(apiKey: string, forceRefresh = false): Promise<string[]> {
  const fp = keyFingerprint(apiKey);
  const working = lastWorkingModelCache.get(fp);
  const envPref = getEnvPreferredModel();

  let discovered: string[] = [];
  try {
    discovered = await discoverGeminiVisionModels(apiKey, forceRefresh);
  } catch (err: any) {
    if (err instanceof GeminiAuthError) {
      throw err;
    }
    logger.warn(`[Gemini-Resolver] Live models.list skipped, using fallback list: ${err?.message || err}`);
  }

  const ordered: string[] = [];
  const pushUnique = (id: string) => {
    const norm = normalizeModelId(id);
    if (norm && !ordered.includes(norm)) ordered.push(norm);
  };

  if (discovered.length > 0) {
    // Only prioritize working / envPref if Google confirms it is present in this key's live model list
    if (working && discovered.includes(working)) pushUnique(working);
    if (envPref && discovered.includes(envPref)) pushUnique(envPref);
    for (const m of discovered) pushUnique(m);
  } else {
    if (working) pushUnique(working);
    if (envPref) pushUnique(envPref);
    for (const m of STATIC_FALLBACK_VISION_MODELS) pushUnique(m);
  }

  // Move models currently on 429 cooldown to the back so fresh/flash-lite models are tried immediately!
  const ready = ordered.filter((m) => !isModelOnRateLimitCooldown(fp, m));
  const cooling = ordered.filter((m) => isModelOnRateLimitCooldown(fp, m));
  return [...ready, ...cooling];
}

function extractTextFromGeminiResult(result: any): string {
  const parts = result?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) return "";
  // Filter out internal thinking/thought parts returned by Gemini 2.5/3.x reasoning models
  const nonThoughtText = parts
    .filter((p: any) => typeof p?.text === "string" && !p?.thought)
    .map((p: any) => p.text)
    .join("")
    .trim();
  if (nonThoughtText) return nonThoughtText;
  return parts
    .filter((p: any) => typeof p?.text === "string")
    .map((p: any) => p.text)
    .join("")
    .trim();
}

/**
 * Builds model-appropriate low-latency thinkingConfig for structured OCR tasks so Gemini 2.5/3.x
 * reasoning models do not spend 40-90s in hidden thinking tokens before returning JSON.
 */
function buildEffectiveGenerationConfig(
  model: string,
  baseCfg?: Record<string, any>,
  fastOcr?: boolean
): Record<string, any> | undefined {
  if (!baseCfg && !fastOcr) return undefined;
  const cfg: Record<string, any> = { ...(baseCfg || {}) };
  if (fastOcr && !cfg.thinkingConfig) {
    const id = model.toLowerCase();
    const verMatch = id.match(/^gemini-(\d+)(?:\.(\d+))?/);
    const major = verMatch ? Number(verMatch[1]) : 0;
    const minor = verMatch && verMatch[2] ? Number(verMatch[2]) : 0;
    if (major >= 3 || id === "gemini-flash-latest" || id === "gemini-flash-lite-latest") {
      cfg.thinkingConfig = { thinkingLevel: "minimal" };
    } else if (major === 2 && minor >= 5) {
      cfg.thinkingConfig = { thinkingBudget: 0 };
    }
  }
  return Object.keys(cfg).length > 0 ? cfg : undefined;
}

/**
 * Calls Gemini `generateContent` with automatic live model discovery & resilient multi-model
 * fallback across HTTP 404 (deprecated/retired model), 429 (per-model quota), and 503.
 */
export async function callGeminiGenerateContent(params: {
  apiKey: string;
  contents: any[];
  generationConfig?: Record<string, any>;
  timeoutMs?: number;
  fastOcr?: boolean;
  logPrefix?: string;
}): Promise<{ text: string; model: string; raw: any }> {
  const apiKey = params.apiKey.trim();
  const fp = keyFingerprint(apiKey);
  const timeoutMs = params.timeoutMs ?? DEFAULT_GENERATE_TIMEOUT_MS;
  const logPrefix = params.logPrefix || "[Gemini]";

  let candidates = await resolveCandidateModels(apiKey, false);
  if (candidates.length === 0) {
    throw new Error(
      "Tidak ditemukan model Gemini Vision yang aktif untuk API Key ini. Periksa kembali project & izin API di Google AI Studio."
    );
  }

  const triedModels = new Set<string>();
  const attemptErrors: Array<{ model: string; status: number; message: string }> = [];
  let refreshedOnce = false;

  for (let idx = 0; idx < candidates.length && triedModels.size < MAX_MODEL_ATTEMPTS; idx++) {
    const model = candidates[idx];
    if (triedModels.has(model)) continue;
    triedModels.add(model);

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const runRequest = async (genCfg?: Record<string, any>) => {
      const payload: Record<string, any> = { contents: params.contents };
      if (genCfg && Object.keys(genCfg).length > 0) {
        payload.generationConfig = genCfg;
      }
      return fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        },
        timeoutMs
      );
    };

    const effectiveGenCfg = buildEffectiveGenerationConfig(model, params.generationConfig, params.fastOcr);

    let response: Response;
    try {
      response = await runRequest(effectiveGenCfg);
    } catch (netErr: any) {
      const msg = netErr?.name === "AbortError" ? `Timeout (> ${Math.round(timeoutMs / 1000)} dtk) menghubungi Gemini API` : netErr?.message || String(netErr);
      logger.warn({ model, err: msg }, `${logPrefix} Gemini network/timeout error`);
      attemptErrors.push({ model, status: 0, message: msg });
      continue;
    }

    // If a specific model rejects thinkingConfig or responseMimeType with 400, strip unsupported fields and retry same model once
    if (!response.ok && response.status === 400 && (effectiveGenCfg?.thinkingConfig || effectiveGenCfg?.responseMimeType)) {
      const errText = await response.text();
      const { message, reason } = extractGoogleErrorDetail(errText, response.statusText);
      if (isApiKeyAuthError(response.status, message, reason)) {
        throw new GeminiAuthError(
          `Gemini API Key tidak valid (${response.status}): ${message}`,
          response.status
        );
      }
      const isThinkingErr = /thinkingConfig|thinkingLevel|thinkingBudget|thinking/i.test(message);
      const isMimeErr = /responseMimeType|JSON mode|mime type/i.test(message);
      if (isThinkingErr || isMimeErr) {
        const strippedCfg = { ...(effectiveGenCfg || {}) };
        if (isThinkingErr) {
          // If thinkingLevel was rejected (e.g., gemini-flash-latest mapping to 2.5), try thinkingBudget: 0 first
          if (strippedCfg.thinkingConfig?.thinkingLevel) {
            strippedCfg.thinkingConfig = { thinkingBudget: 0 };
          } else {
            delete strippedCfg.thinkingConfig;
          }
        }
        if (isMimeErr) delete strippedCfg.responseMimeType;
        logger.info({ model, isThinkingErr, isMimeErr, nextThinking: strippedCfg.thinkingConfig ?? null }, `${logPrefix} Retrying model with relaxed generationConfig`);
        try {
          response = await runRequest(Object.keys(strippedCfg).length > 0 ? strippedCfg : undefined);
          // If thinkingBudget: 0 also got 400 on thinkingConfig, retry once more with thinkingConfig removed completely
          if (!response.ok && response.status === 400 && strippedCfg.thinkingConfig) {
            const errText2 = await response.text();
            const d2 = extractGoogleErrorDetail(errText2, response.statusText);
            if (/thinkingConfig|thinkingLevel|thinkingBudget|thinking/i.test(d2.message)) {
              const noThinkCfg = { ...strippedCfg };
              delete noThinkCfg.thinkingConfig;
              response = await runRequest(Object.keys(noThinkCfg).length > 0 ? noThinkCfg : undefined);
            } else {
              attemptErrors.push({ model, status: 400, message: d2.message });
              continue;
            }
          }
        } catch (retryErr: any) {
          attemptErrors.push({ model, status: 0, message: retryErr?.message || String(retryErr) });
          continue;
        }
      } else {
        logger.warn({ model, status: response.status, message }, `${logPrefix} Gemini API 400`);
        attemptErrors.push({ model, status: response.status, message });
        if (/not found|not supported|deprecated|retired|invalid model/i.test(message)) {
          continue;
        }
        throw new Error(`Gemini Vision API error (400 - ${model}): ${message}`);
      }
    }

    if (!response.ok) {
      const errText = await response.text();
      const { message, reason } = extractGoogleErrorDetail(errText, response.statusText);
      logger.warn({ model, status: response.status, message }, `${logPrefix} Gemini API call failed`);

      if (isApiKeyAuthError(response.status, message, reason)) {
        throw new GeminiAuthError(
          `Gemini API Key tidak valid atau ditolak Google (${response.status}): ${message}`,
          response.status
        );
      }

      attemptErrors.push({ model, status: response.status, message });

      // Model deprecated/retired (404), per-model quota exceeded (429), or overloaded (503/500): try next discovered model
      if (
        response.status === 404 ||
        response.status === 429 ||
        response.status === 503 ||
        response.status === 500
      ) {
        if (response.status === 429) {
          markModelRateLimited(fp, model, message);
        }
        if (response.status === 404 && lastWorkingModelCache.get(fp) === model) {
          lastWorkingModelCache.delete(fp);
        }
        if (response.status === 404 && !refreshedOnce) {
          refreshedOnce = true;
          try {
            const fresh = await resolveCandidateModels(apiKey, true);
            for (const fm of fresh) {
              if (!candidates.includes(fm)) candidates.push(fm);
            }
          } catch {
            // keep existing candidate queue
          }
        }
        continue;
      }

      throw new Error(`Gemini Vision API error (${response.status} - ${model}): ${message}`);
    }

    const result = (await response.json()) as any;
    const text = extractTextFromGeminiResult(result);
    if (!text) {
      const finishReason = result?.candidates?.[0]?.finishReason || result?.promptFeedback?.blockReason || "EMPTY";
      logger.warn({ model, finishReason }, `${logPrefix} Empty response from Gemini model`);
      attemptErrors.push({ model, status: 200, message: `Respons kosong (${finishReason})` });
      continue;
    }

    lastWorkingModelCache.set(fp, model);
    return { text, model, raw: result };
  }

  const all429 = attemptErrors.length > 0 && attemptErrors.every((e) => e.status === 429);
  if (all429) {
    const last = attemptErrors[attemptErrors.length - 1];
    throw new Error(
      `Kuota / rate limit Gemini API terlampaui (429) pada semua model yang dicoba (${Array.from(triedModels).join(", ")}). Tunggu 1 menit atau cek kuota billing di Google AI Studio. Detail: ${last.message}`
    );
  }

  const last = attemptErrors[attemptErrors.length - 1];
  throw new Error(
    last
      ? `Gemini Vision API gagal (${last.status || "NET"} - dicoba: ${Array.from(triedModels).join(", ")}): ${last.message}`
      : "Gemini Vision API gagal merespons."
  );
}

/**
 * Safely parses JSON returned by a Gemini model, tolerating markdown code fences or stray prose.
 */
export function parseGeminiJsonResponse<T = any>(rawText: string): T {
  const trimmed = String(rawText || "").trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const unfenced = trimmed
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    try {
      return JSON.parse(unfenced) as T;
    } catch {
      const firstBrace = unfenced.indexOf("{");
      const lastBrace = unfenced.lastIndexOf("}");
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        return JSON.parse(unfenced.slice(firstBrace, lastBrace + 1)) as T;
      }
      throw new Error("Format JSON dari Gemini Vision API tidak valid.");
    }
  }
}
