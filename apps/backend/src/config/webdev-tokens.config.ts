export const WEBDEV_AUTH_MODE = "bearer" as const;

export interface WebdevApiTokenPair {
  api: string;
  url: string;
  token: string;
}

export const WEBDEV_API_TOKEN_PAIRS: readonly WebdevApiTokenPair[] = [
  {
    api: "electric_pln",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_pln",
    token: "$pln$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "electric_wf1",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_wf1",
    token: "$wf1$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "electric_wf2",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_wf2",
    token: "$wf2$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "electric_plts",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_plts",
    token: "$plts$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "electric_ew21",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew21",
    token: "$ew21$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "electric_ew22",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew22",
    token: "$ew22$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "electric_ew23",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew23",
    token: "$ew23$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "electric_ew24",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew24",
    token: "$ew24$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "hvac_retain_plc1",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/hvac_retain_plc1",
    token: "$plc1$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "hvac_retain_plc2_2",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/hvac_retain_plc2_2",
    token: "$plc2_2$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "hvac_retain_plc2_3",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/hvac_retain_plc2_3",
    token: "$plc2_3$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "boiler",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/boiler",
    token: "$boiler$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "cooling3",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/cooling3",
    token: "$coolingwf1$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  },
  {
    api: "raw_water",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/raw_water",
    token: "$raw_water$12$KUE/o8aKksxoT5/CpFH5s.IFCkIfsVNDR51Q21PHMPJsqS/9tuZ7K"
  }
];

const ALLOWED_WEBDEV_HOSTS = new Set(["10.3.164.3:8088", "10.3.161.3:8088"]);

const ALIAS_TO_ENDPOINT: Record<string, string> = {
  boiler_gas_consumption: "boiler"
};

export function extractWebdevEndpointName(urlOrAlias: string): string {
  const clean = String(urlOrAlias || "").trim();
  if (!clean) return "";
  const lower = clean.toLowerCase();
  if (ALIAS_TO_ENDPOINT[lower]) return ALIAS_TO_ENDPOINT[lower];

  const match = /\/system\/webdev\/Utility_Dashboard\/([^/?#]+)/i.exec(clean);
  if (match && match[1]) {
    const extracted = match[1].toLowerCase();
    return ALIAS_TO_ENDPOINT[extracted] || extracted;
  }

  if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
    return lower;
  }
  return "";
}

function isAllowedWebdevUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return ALLOWED_WEBDEV_HOSTS.has(parsed.host.toLowerCase());
  } catch {
    return false;
  }
}

export function findWebdevTokenPair(urlOrAlias: string): WebdevApiTokenPair | undefined {
  const clean = String(urlOrAlias || "").trim();
  if (!clean) return undefined;

  // Never attach internal Ignition tokens to untrusted external URLs
  if ((clean.startsWith("http://") || clean.startsWith("https://")) && !isAllowedWebdevUrl(clean)) {
    return WEBDEV_API_TOKEN_PAIRS.find(
      (p) => p.url.toLowerCase() === clean.split("?")[0].toLowerCase()
    );
  }

  const endpointName = extractWebdevEndpointName(clean);
  if (!endpointName) return undefined;

  return WEBDEV_API_TOKEN_PAIRS.find((p) => p.api.toLowerCase() === endpointName);
}

export function resolveWebdevAuth(
  urlOrAlias: string,
  overrideToken?: string
): {
  token: string;
  authMode: typeof WEBDEV_AUTH_MODE;
  pair?: WebdevApiTokenPair;
} {
  const pair = findWebdevTokenPair(urlOrAlias);
  const endpointKey = (pair?.api || extractWebdevEndpointName(urlOrAlias) || "").toUpperCase();
  const envPerApi = endpointKey ? process.env[`WEBDEV_TOKEN_${endpointKey}`] : undefined;

  const candidates = [overrideToken, pair?.token, envPerApi, process.env.WEBDEV_API_TOKEN];
  let resolvedToken = "";
  for (const c of candidates) {
    if (typeof c === "string" && c.trim().length > 0) {
      resolvedToken = c.trim();
      break;
    }
  }

  return { token: resolvedToken, authMode: WEBDEV_AUTH_MODE, pair };
}

export function buildWebdevRequest(
  urlOrAlias: string,
  options: {
    token?: string;
    extraHeaders?: Record<string, string>;
  } = {}
): {
  url: string;
  headers: Record<string, string>;
  appliedMode: typeof WEBDEV_AUTH_MODE | "none";
  pair?: WebdevApiTokenPair;
} {
  const clean = String(urlOrAlias || "").trim();
  const { token, pair } = resolveWebdevAuth(clean, options.token);

  const resolvedUrl =
    clean.startsWith("http://") || clean.startsWith("https://")
      ? clean
      : pair?.url || `http://10.3.164.3:8088/system/webdev/Utility_Dashboard/${clean}`;

  const headers: Record<string, string> = {
    "Cache-Control": "no-cache",
    "Pragma": "no-cache",
    ...(options.extraHeaders || {})
  };

  const hasCustomAuth = Object.keys(options.extraHeaders || {}).some(
    (k) => k.toLowerCase() === "authorization"
  );

  if (!token || hasCustomAuth) {
    return { url: resolvedUrl, headers, appliedMode: "none", pair };
  }

  // Only inject Bearer token if URL is an alias or points to an allowed WebDev host/configured pair URL
  if (
    (resolvedUrl.startsWith("http://") || resolvedUrl.startsWith("https://")) &&
    !isAllowedWebdevUrl(resolvedUrl) &&
    !pair
  ) {
    return { url: resolvedUrl, headers, appliedMode: "none", pair };
  }

  headers["Authorization"] = `Bearer ${token}`;
  return { url: resolvedUrl, headers, appliedMode: WEBDEV_AUTH_MODE, pair };
}

export function isWebdevUnauthorizedResponse(httpStatus: number, payload: any): boolean {
  if (httpStatus === 401 || httpStatus === 403) return true;
  if (payload && typeof payload === "object" && payload.success === false) {
    const msg = String(payload.message || payload.error || "").toLowerCase();
    if (msg.includes("unauthorized") || msg.includes("invalid token") || msg.includes("forbidden")) {
      return true;
    }
  }
  return false;
}
