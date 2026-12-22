import {
  WEBDEV_AUTH_MODE,
  buildWebdevRequest,
  isWebdevUnauthorizedResponse,
  resolveWebdevAuth
} from "../config/webdev-tokens.config";

export const ELECTRIC_EW24_API_URL =
  "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew24";

// Opsional: bisa isi token di sini atau langsung di WEBDEV_API_TOKEN_PAIRS (src/config/webdev-tokens.config.ts)
export const ELECTRIC_EW24_API_TOKEN = "";

export interface FetchElectricEw24Options {
  token?: string;
  timeoutMs?: number;
  url?: string;
}

export interface FetchElectricEw24Result {
  ok: boolean;
  httpStatus: number;
  authMode: typeof WEBDEV_AUTH_MODE | "none";
  resolvedUrl: string;
  unauthorized: boolean;
  data: any;
  error?: string;
}

export function resolveElectricEw24Token(overrideToken?: string): string {
  const manualOverride =
    overrideToken && overrideToken.trim().length > 0
      ? overrideToken.trim()
      : ELECTRIC_EW24_API_TOKEN.trim();
  const { token } = resolveWebdevAuth(
    "electric_ew24",
    manualOverride || process.env.ELECTRIC_EW24_API_TOKEN
  );
  return token;
}

export function buildElectricEw24Request(baseUrl: string, token: string) {
  return buildWebdevRequest(baseUrl, { token });
}

export const isElectricEw24Unauthorized = isWebdevUnauthorizedResponse;

export async function fetchElectricEw24Data(
  options: FetchElectricEw24Options = {}
): Promise<FetchElectricEw24Result> {
  const baseUrl = options.url || ELECTRIC_EW24_API_URL;
  const token = resolveElectricEw24Token(options.token);
  const timeoutMs = options.timeoutMs ?? 5000;

  const { url, headers, appliedMode } = buildWebdevRequest(baseUrl, { token });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: controller.signal
    });
    clearTimeout(timer);

    const rawText = await res.text();
    let parsed: any = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = rawText;
    }

    const unauthorized = isWebdevUnauthorizedResponse(res.status, parsed);
    const ok =
      res.ok &&
      !unauthorized &&
      parsed !== null &&
      (typeof parsed !== "object" || parsed.success !== false);

    return {
      ok,
      httpStatus: res.status,
      authMode: appliedMode,
      resolvedUrl: url,
      unauthorized,
      data: parsed,
      ...(ok
        ? {}
        : {
            error: unauthorized
              ? `Unauthorized (${typeof parsed === "object" && parsed?.message ? parsed.message : `HTTP ${res.status}`})`
              : `HTTP ${res.status} ${res.statusText}`
          })
    };
  } catch (err: any) {
    clearTimeout(timer);
    return {
      ok: false,
      httpStatus: 0,
      authMode: appliedMode,
      resolvedUrl: url,
      unauthorized: false,
      data: null,
      error:
        err?.name === "AbortError"
          ? `Timeout after ${timeoutMs}ms`
          : err?.message || "Network error"
    };
  }
}
