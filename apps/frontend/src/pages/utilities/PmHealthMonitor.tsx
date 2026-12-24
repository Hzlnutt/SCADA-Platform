import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import { useAuthStore, getAccessToken } from "../../store/auth.store";
import { useSystemStore } from "../../store/system.store";
import { isSeniorUnitHeadOrAdmin } from "../../utils/roles";
import { buildApiUrl, deleteJson, getJson, patchJson, postJson } from "../../services/api.client";
import type {
  AnomalyEvent,
  AnomalyType,
  ChecklistResponse,
  CrosscheckSummariesResponse,
  HealthResponse,
  LivePmTelemetryItem,
  LiveTelemetryResponse,
  OverviewResponse,
  PmCatalogMeta,
  PmChecklistItem,
  PmChecklistPatch,
  PmCrosscheckSummaryItem,
  PmHealthSummary,
  SimplePmStatus,
  SourceTable
} from "../../components/pm-health/pmHealth.types";
import {
  anomalyTypeMeta,
  fmtDelta,
  fmtNumber,
  getChecklistProgress,
  getDaysAgoIso,
  getEmptyChecklistItem,
  getLocalTodayIso,
  normalizePfDisplay,
  resolveSimplePmStatus,
  simpleStatusMeta,
  sourceTableShort
} from "../../components/pm-health/pmHealth.utils";
import { PmMiniSparkline } from "../../components/pm-health/PmMiniSparkline";
import { PmHealthDetailModal } from "../../components/pm-health/PmHealthDetailModal";
import { PmChecklistPanel } from "../../components/pm-health/PmChecklistPanel";
import { PmChecklistUnlockModal } from "../../components/pm-health/PmChecklistUnlockModal";
import { PmCrosscheckPanel } from "../../components/pm-health/PmCrosscheckPanel";
import { PmLiveParametersPanel } from "../../components/pm-health/PmLiveParametersPanel";
import {
  PmDiscoverRegisterModal,
  type DiscoverNewPmsResponse
} from "../../components/pm-health/PmDiscoverRegisterModal";
import {
  PmEditIdentityModal,
  type PmEditTarget
} from "../../components/pm-health/PmEditIdentityModal";
import { syncDynamicPmMapping } from "../../data/pmMapping";

type MainTab = "overview" | "checklist" | "crosscheck" | "logs" | "audit";
type MonitorViewMode = "table" | "cards";

const AUTO_REFRESH_MS = 15_000;
const LIVE_POLL_INTERVAL_MS = 1_000;

function formatVoltCompact(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return fmtNumber(val, Math.abs(val) < 100 ? 2 : 1);
}

function formatUnlockCountdown(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = String(Math.floor(safe / 60)).padStart(2, "0");
  const s = String(safe % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function parseChecklistApiError(err: unknown): { message: string; isLocked: boolean } {
  const raw = err instanceof Error ? err.message : String(err || "");
  try {
    const parsed = JSON.parse(raw);
    const isLocked = parsed?.code === "CHECKLIST_LOCKED";
    const message =
      (typeof parsed?.error === "string" && parsed.error.trim()) ||
      (typeof parsed?.message === "string" && parsed.message.trim()) ||
      raw;
    return { message, isLocked };
  } catch {
    return {
      message: raw || "Permintaan gagal.",
      isLocked: raw.includes("CHECKLIST_LOCKED") || raw.toLowerCase().includes("terkunci")
    };
  }
}

export default function PmHealthMonitor() {
  const currentUser = useAuthStore((s) => s.user);
  const role = currentUser?.role ?? "user";
  const isAdmin = isSeniorUnitHeadOrAdmin(role);
  const theme = useSystemStore((s) => s.theme);
  const isDark = theme === "dark";

  const [livePollingEnabled, setLivePollingEnabled] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return localStorage.getItem("scada_pm_live_polling") !== "off";
  });

  useEffect(() => {
    localStorage.setItem("scada_pm_live_polling", livePollingEnabled ? "on" : "off");
  }, [livePollingEnabled]);

  // Global monitoring state
  const [activeTab, setActiveTab] = useState<MainTab>("overview");
  const [viewMode, setViewMode] = useState<MonitorViewMode>("table");
  const [expandedPmIds, setExpandedPmIds] = useState<Record<string, boolean>>({});
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Conflict-free 1-second live endpoint telemetry (all 28 raw parameters per PM)
  const [liveTelemetryMap, setLiveTelemetryMap] = useState<Record<string, LivePmTelemetryItem>>({});
  const [liveSource, setLiveSource] = useState<"live_endpoint" | "db_fallback" | null>(null);
  const [liveLastTickWib, setLiveLastTickWib] = useState<string | null>(null);

  // Baseline "Pantau Mulai Sekarang" state
  const [resetAt, setResetAt] = useState<string | null>(null);
  const [windowMode, setWindowMode] = useState<"since_reset" | "hours">("hours");
  const [resettingBaseline, setResettingBaseline] = useState(false);
  const [healthHydrated, setHealthHydrated] = useState(false);
  const initialHydratedRef = useRef(false);

  // Overview filter state (strictly 2 statuses: normal & bermasalah)
  const [windowHours, setWindowHours] = useState<number>(24);
  const [sourceFilter, setSourceFilter] = useState<"both" | SourceTable>("both");
  const [statusFilter, setStatusFilter] = useState<"all" | SimplePmStatus>("all");
  const [factoryFilter, setFactoryFilter] = useState<string>("all");
  const [pmSearch, setPmSearch] = useState<string>("");

  // Logs tab state
  const [logs, setLogs] = useState<AnomalyEvent[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [unackedCount, setUnackedCount] = useState(0);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logSearch, setLogSearch] = useState("");
  const [logTypeFilter, setLogTypeFilter] = useState<"all" | AnomalyType>("all");
  const [logSourceFilter, setLogSourceFilter] = useState<"both" | SourceTable>("both");
  const [logAckFilter, setLogAckFilter] = useState<"all" | "open" | "acked">("all");
  const [logStartDate, setLogStartDate] = useState("");
  const [logEndDate, setLogEndDate] = useState("");

  // Audit historical scan state
  const [auditStartDate, setAuditStartDate] = useState(getDaysAgoIso(2));
  const [auditEndDate, setAuditEndDate] = useState(getLocalTodayIso());
  const [auditSource, setAuditSource] = useState<"both" | SourceTable>("both");
  const [auditPmId, setAuditPmId] = useState("all");
  const [auditSaveBeforeReset, setAuditSaveBeforeReset] = useState(false);
  const [auditRunning, setAuditRunning] = useState(false);
  const [auditResult, setAuditResult] = useState<{
    scannedAt: string;
    minuteRowsScanned: number;
    hourlyRowsScanned: number;
    detectedCount: number;
    newlyLoggedCount: number;
    anomalies: AnomalyEvent[];
  } | null>(null);

  // Verification Checklist state (eWON, Endpoint, Panel LCD)
  const [checklistMap, setChecklistMap] = useState<Record<string, PmChecklistItem>>({});
  const [checklistCatalog, setChecklistCatalog] = useState<PmCatalogMeta[]>([]);
  const [checklistLoading, setChecklistLoading] = useState(false);
  const [savingChecklistPmIds, setSavingChecklistPmIds] = useState<Record<string, boolean>>({});
  const [checklistError, setChecklistError] = useState<string | null>(null);

  // Multi-Image AI Crosscheck state (per PM)
  const [crosscheckSummaries, setCrosscheckSummaries] = useState<Record<string, PmCrosscheckSummaryItem>>({});
  const [crosscheckPmId, setCrosscheckPmId] = useState<string>("PM132");

  const handleOpenCrosscheckForPm = useCallback((pmId: string) => {
    const norm = pmId.trim().toUpperCase();
    if (norm) setCrosscheckPmId(norm);
    setActiveTab("crosscheck");
  }, []);

  const handleCrosscheckSummaryUpdated = useCallback(
    (pmId: string, summary: PmCrosscheckSummaryItem | null) => {
      const key = pmId.trim().toUpperCase();
      setCrosscheckSummaries((prev) => {
        const next = { ...prev };
        if (summary && (summary.imageCount > 0 || summary.hasLiveEndpoint || summary.comparedParams > 0)) {
          next[key] = summary;
        } else {
          delete next[key];
        }
        return next;
      });
    },
    []
  );

  // Lock protection state for editing PM verification checklist (requires account password to unlock)
  const [checklistUnlockToken, setChecklistUnlockToken] = useState<string | null>(null);
  const [checklistUnlockExpiresAt, setChecklistUnlockExpiresAt] = useState<number | null>(null);
  const [unlockModalOpen, setUnlockModalOpen] = useState(false);
  const [unlockRemainingSec, setUnlockRemainingSec] = useState(0);

  const isChecklistUnlocked = Boolean(
    checklistUnlockToken && checklistUnlockExpiresAt && unlockRemainingSec > 0
  );
  const checklistUnlockTokenRef = useRef<string | null>(checklistUnlockToken);
  checklistUnlockTokenRef.current = isChecklistUnlocked ? checklistUnlockToken : null;

  useEffect(() => {
    if (!checklistUnlockToken || !checklistUnlockExpiresAt) {
      setUnlockRemainingSec(0);
      return;
    }
    const updateRemaining = () => {
      const diff = Math.ceil((checklistUnlockExpiresAt - Date.now()) / 1000);
      if (diff <= 0) {
        setChecklistUnlockToken(null);
        setChecklistUnlockExpiresAt(null);
        setUnlockRemainingSec(0);
      } else {
        setUnlockRemainingSec(diff);
      }
    };
    updateRemaining();
    const timer = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(timer);
  }, [checklistUnlockToken, checklistUnlockExpiresAt]);

  const handleLockChecklist = useCallback(() => {
    setChecklistUnlockToken(null);
    setChecklistUnlockExpiresAt(null);
    setUnlockRemainingSec(0);
  }, []);

  const handleOpenUnlockModal = useCallback(() => {
    setChecklistError(null);
    setUnlockModalOpen(true);
  }, []);

  const handleCloseUnlockModal = useCallback(() => {
    setUnlockModalOpen(false);
  }, []);

  const handleUnlockedChecklist = useCallback(
    ({ unlockToken, expiresAt }: { unlockToken: string; expiresAt: number }) => {
      setChecklistUnlockToken(unlockToken);
      setChecklistUnlockExpiresAt(expiresAt);
      setUnlockModalOpen(false);
      setChecklistError(null);
    },
    []
  );

  const handleCloseDetailModal = useCallback(() => {
    setSelectedPmId(null);
  }, []);

  const toggleExpandPm = useCallback((pmId: string) => {
    const key = pmId.toUpperCase();
    setExpandedPmIds((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const checklistRemainingLabel = isChecklistUnlocked ? formatUnlockCountdown(unlockRemainingSec) : null;

  const [selectedPmId, setSelectedPmId] = useState<string | null>(null);
  const [manualScanning, setManualScanning] = useState(false);

  // Master PM Discovery & Onboarding modal state (scans all 3 Ignition APIs: EW21/EW22/EW23)
  const [discoverModalOpen, setDiscoverModalOpen] = useState(false);
  const [discoveredNewCount, setDiscoveredNewCount] = useState<number>(0);
  const [editPmTarget, setEditPmTarget] = useState<PmEditTarget | null>(null);

  const openEditPmModal = useCallback(
    (pm: { pmId: string; pmName: string; factory: string; area: string }) => {
      const meta = checklistCatalog.find(
        (c) => c.pmId.toUpperCase() === pm.pmId.toUpperCase()
      );
      setEditPmTarget({
        pmId: pm.pmId,
        name: pm.pmName,
        factory: pm.factory,
        area: pm.area,
        model: meta?.model || "Power Meter"
      });
    },
    [checklistCatalog]
  );

  const fetchDiscoverNewCount = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const res = await getJson<DiscoverNewPmsResponse>("/pm-health/discover-new");
      if (res?.ok) {
        setDiscoveredNewCount(Array.isArray(res.unregisteredPms) ? res.unregisteredPms.length : 0);
        if (Array.isArray(res.dynamicRegisteredPms) && res.dynamicRegisteredPms.length > 0) {
          syncDynamicPmMapping(res.dynamicRegisteredPms);
        }
      }
    } catch {
      // Non-fatal background check
    }
  }, [isAdmin]);

  const fetchChecklist = useCallback(
    async (silent = false) => {
      if (!isAdmin) return;
      if (!silent) setChecklistLoading(true);
      try {
        const json = await getJson<ChecklistResponse>("/pm-health/checklist");
        setChecklistMap(json.items || {});
        if (Array.isArray(json.catalog)) {
          setChecklistCatalog(json.catalog);
          syncDynamicPmMapping(json.catalog);
        }
        setChecklistError(null);
      } catch (err: any) {
        if (!silent) {
          setChecklistError(err?.message || "Gagal memuat checklist verifikasi PM");
        }
      } finally {
        if (!silent) setChecklistLoading(false);
      }
    },
    [isAdmin]
  );

  const fetchHealth = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const json = await getJson<HealthResponse>("/pm-health/health");
      setHealth(json);
      setUnackedCount(json.logs.unacknowledgedCount);
      const serverResetAt = json.logs.resetAt ?? json.monitor.resetAt ?? null;
      setResetAt(serverResetAt);
      if (!initialHydratedRef.current) {
        initialHydratedRef.current = true;
        if (serverResetAt) {
          setWindowMode("since_reset");
        }
      }
    } catch {
      // ignore transient error
    } finally {
      setHealthHydrated(true);
    }
  }, [isAdmin]);

  const fetchOverview = useCallback(
    async (overrideMode?: "since_reset" | "hours", options?: { silent?: boolean }) => {
      if (!isAdmin) return;
      const silent = Boolean(options?.silent);
      if (!silent) {
        setOverviewLoading(true);
        setOverviewError(null);
      }
      try {
        const effectiveMode = overrideMode ?? windowMode;
        const qs = new URLSearchParams({ source: sourceFilter });
        if (effectiveMode === "since_reset") {
          qs.set("sinceReset", "true");
        } else {
          qs.set("hours", String(windowHours));
        }
        const json = await getJson<OverviewResponse>(`/pm-health/overview?${qs.toString()}`);
        setOverview(json);
        setOverviewError(null);
        setUnackedCount(json.logStats.unacknowledgedCount);
        setResetAt(json.logStats.resetAt ?? null);
      } catch (err: any) {
        if (!silent) {
          setOverviewError(parseChecklistApiError(err).message || "Gagal memuat data Power Meter");
        }
      } finally {
        if (!silent) {
          setOverviewLoading(false);
        }
      }
    },
    [isAdmin, windowMode, windowHours, sourceFilter]
  );

  const fetchLogs = useCallback(
    async (silent = false) => {
      if (!isAdmin) return;
      if (!silent) setLogsLoading(true);
      try {
        const qs = new URLSearchParams({
          type: logTypeFilter,
          source: logSourceFilter,
          ack: logAckFilter,
          limit: "1000"
        });
        if (logSearch.trim()) qs.set("search", logSearch.trim());
        if (logStartDate) qs.set("startDate", logStartDate);
        if (logEndDate) qs.set("endDate", logEndDate);

        const json = await getJson<{
          logs: AnomalyEvent[];
          total: number;
          unreadCount: number;
          unacknowledgedCount: number;
          resetAt?: string | null;
        }>(`/pm-health/logs?${qs.toString()}`);
        setLogs(json.logs || []);
        setLogsTotal(json.total || 0);
        setUnackedCount(json.unacknowledgedCount || 0);
        if ("resetAt" in json) {
          setResetAt(json.resetAt ?? null);
        }
      } catch {
        // ignore
      } finally {
        if (!silent) setLogsLoading(false);
      }
    },
    [isAdmin, logTypeFilter, logSourceFilter, logAckFilter, logSearch, logStartDate, logEndDate]
  );

  const fetchHealthRef = useRef(fetchHealth);
  fetchHealthRef.current = fetchHealth;
  const fetchOverviewRef = useRef(fetchOverview);
  fetchOverviewRef.current = fetchOverview;
  const fetchLogsRef = useRef(fetchLogs);
  fetchLogsRef.current = fetchLogs;
  const fetchChecklistRef = useRef(fetchChecklist);
  fetchChecklistRef.current = fetchChecklist;
  const fetchDiscoverNewCountRef = useRef(fetchDiscoverNewCount);
  fetchDiscoverNewCountRef.current = fetchDiscoverNewCount;
  const autoRefreshInFlightRef = useRef(false);

  useEffect(() => {
    if (!isAdmin) return;
    void fetchHealth();
  }, [isAdmin, fetchHealth]);

  useEffect(() => {
    if (!isAdmin || !healthHydrated) return;
    void fetchOverview();
  }, [isAdmin, healthHydrated, fetchOverview]);

  useEffect(() => {
    if (!isAdmin) return;
    void fetchLogs();
  }, [isAdmin, fetchLogs]);

  const fetchCrosscheckSummaries = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const json = await getJson<CrosscheckSummariesResponse>("/pm-health/crosscheck");
      if (json?.summaries) {
        setCrosscheckSummaries(json.summaries);
      }
    } catch {
      // ignore transient error
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return;
    void fetchChecklist();
    void fetchCrosscheckSummaries();
    void fetchDiscoverNewCount();
  }, [isAdmin, fetchChecklist, fetchCrosscheckSummaries, fetchDiscoverNewCount]);

  // Stable, conflict-free 1-second sequential poller for ALL 28 live endpoint parameters per PM.
  // Uses recursive setTimeout + AbortController + single-flight execution so requests NEVER overlap.
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    let timerId: number | null = null;
    let activeController: AbortController | null = null;

    const scheduleNext = (delayMs: number) => {
      if (cancelled || !livePollingEnabled) return;
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        void pollOnce();
      }, delayMs);
    };

    const pollOnce = async () => {
      if (cancelled) return;
      if (document.visibilityState !== "visible") {
        scheduleNext(LIVE_POLL_INTERVAL_MS);
        return;
      }

      const startedAt = performance.now();
      const controller = new AbortController();
      activeController = controller;

      try {
        const json = await getJson<LiveTelemetryResponse>("/pm-health/live-telemetry", {
          signal: controller.signal,
          cache: "no-store"
        });
        if (!cancelled && json?.ok && json.items) {
          setLiveTelemetryMap(json.items);
          setLiveSource(json.source);
          setLiveLastTickWib(json.serverTimeWib || null);
        }
      } catch {
        // Ignore transient network errors or aborts; next cycle retries cleanly
      } finally {
        if (activeController === controller) {
          activeController = null;
        }
        const elapsed = performance.now() - startedAt;
        const nextDelay = Math.max(250, LIVE_POLL_INTERVAL_MS - elapsed);
        scheduleNext(nextDelay);
      }
    };

    // Always run an initial fetch immediately so live values appear right away,
    // then continue at a steady 1-second rhythm when livePollingEnabled is true.
    void pollOnce();

    const onVisibilityChange = () => {
      if (!cancelled && livePollingEnabled && document.visibilityState === "visible" && !activeController) {
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
        void pollOnce();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      if (activeController) activeController.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [isAdmin, livePollingEnabled]);

  // Background anomaly & overview sync every 15s (decoupled from 1s live parameter polling)
  useEffect(() => {
    if (!isAdmin || !livePollingEnabled) return;

    const runAutoRefresh = async () => {
      if (document.visibilityState !== "visible") return;
      if (autoRefreshInFlightRef.current) return;
      autoRefreshInFlightRef.current = true;
      try {
        await Promise.all([
          fetchOverviewRef.current(undefined, { silent: true }),
          fetchHealthRef.current(),
          fetchLogsRef.current(true),
          fetchChecklistRef.current(true)
        ]);
      } finally {
        autoRefreshInFlightRef.current = false;
      }
    };

    const interval = window.setInterval(() => {
      void runAutoRefresh();
    }, AUTO_REFRESH_MS);

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        void runAutoRefresh();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    window.addEventListener("focus", onVisibilityOrFocus);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
    };
  }, [isAdmin, livePollingEnabled]);

  // Authenticated SSE stream for silent checklist, crosscheck, and baseline sync (no popup notifications)
  useEffect(() => {
    if (!isAdmin) return;
    const token = getAccessToken();
    if (!token) return;

    const sseUrl = `${buildApiUrl("/pm-health/events")}?token=${encodeURIComponent(token)}`;
    const es = new EventSource(sseUrl);

    const onAnomaly = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        if (data.stats) {
          setUnackedCount(data.stats.unacknowledgedCount ?? 0);
          if ("resetAt" in data.stats) setResetAt(data.stats.resetAt ?? null);
        }
        void fetchOverviewRef.current(undefined, { silent: true });
        void fetchLogsRef.current(true);
      } catch {
        // ignore parse error
      }
    };

    const onHeartbeat = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        if (data.stats) {
          setUnackedCount(data.stats.unacknowledgedCount ?? 0);
          if ("resetAt" in data.stats) setResetAt(data.stats.resetAt ?? null);
        }
        void fetchHealthRef.current();
        void fetchOverviewRef.current(undefined, { silent: true });
      } catch {
        // ignore
      }
    };

    const onBaselineReset = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        const nextResetAt: string | null = data.resetAt ?? null;
        setResetAt(nextResetAt);
        setWindowMode(nextResetAt ? "since_reset" : "hours");
        void fetchHealthRef.current();
        void fetchOverviewRef.current(nextResetAt ? "since_reset" : "hours", { silent: true });
        void fetchLogsRef.current(true);
      } catch {
        // ignore
      }
    };

    const onChecklistUpdated = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        const updatedItem = data?.item as PmChecklistItem | undefined;
        if (updatedItem && updatedItem.pmId) {
          const key = updatedItem.pmId.toUpperCase();
          setChecklistMap((prev) => ({ ...prev, [key]: updatedItem }));
        }
      } catch {
        // ignore
      }
    };

    const onChecklistReset = () => {
      setChecklistMap({});
    };

    const onCrosscheckUpdated = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        const pmId = typeof data?.pmId === "string" ? data.pmId.toUpperCase() : "";
        if (!pmId) return;
        if (data?.cleared) {
          setCrosscheckSummaries((prev) => {
            const next = { ...prev };
            delete next[pmId];
            return next;
          });
        } else if (data?.summary) {
          setCrosscheckSummaries((prev) => ({ ...prev, [pmId]: data.summary }));
        }
      } catch {
        // ignore
      }
    };

    const onPmRegistryUpdated = () => {
      void fetchChecklistRef.current(true);
      void fetchOverviewRef.current(undefined, { silent: true });
      void fetchHealthRef.current();
      void fetchDiscoverNewCountRef.current();
    };

    es.addEventListener("anomaly", onAnomaly);
    es.addEventListener("heartbeat_scan", onHeartbeat);
    es.addEventListener("baseline_reset", onBaselineReset);
    es.addEventListener("checklist_updated", onChecklistUpdated);
    es.addEventListener("checklist_reset", onChecklistReset);
    es.addEventListener("crosscheck_updated", onCrosscheckUpdated);
    es.addEventListener("pm_registry_updated", onPmRegistryUpdated);
    return () => {
      es.removeEventListener("anomaly", onAnomaly);
      es.removeEventListener("heartbeat_scan", onHeartbeat);
      es.removeEventListener("baseline_reset", onBaselineReset);
      es.removeEventListener("checklist_updated", onChecklistUpdated);
      es.removeEventListener("checklist_reset", onChecklistReset);
      es.removeEventListener("crosscheck_updated", onCrosscheckUpdated);
      es.removeEventListener("pm_registry_updated", onPmRegistryUpdated);
      es.close();
    };
  }, [isAdmin]);

  const handleManualScanNow = async () => {
    setManualScanning(true);
    try {
      await postJson(
        "/pm-health/scan",
        windowMode === "since_reset" && resetAt
          ? { sinceReset: true, source: sourceFilter }
          : { hours: windowHours, source: sourceFilter }
      );
      await Promise.all([fetchHealth(), fetchOverview(), fetchLogs(), fetchChecklist(true), fetchDiscoverNewCount()]);
    } finally {
      setManualScanning(false);
    }
  };

  const handleResetBaselineNow = async () => {
    const confirmed = window.confirm(
      "Reset seluruh log lokal Power Meter Monitoring dan mulai pemantauan bersih mulai DARI SEKARANG ke depan?\n\n" +
        "• Anomali lama sebelum jam ini tidak akan masuk lagi ke log.\n" +
        "• Database SCADA 100% aman (read-only, tidak berubah sama sekali)."
    );
    if (!confirmed) return;

    setResettingBaseline(true);
    try {
      const json = await postJson<{ resetAt: string | null }>("/pm-health/monitor/reset-baseline", {});
      setResetAt(json.resetAt ?? null);
      setWindowMode("since_reset");
      setStatusFilter("all");
      await Promise.all([fetchHealth(), fetchOverview("since_reset"), fetchLogs()]);
    } finally {
      setResettingBaseline(false);
    }
  };

  const handleClearBaseline = async () => {
    setResettingBaseline(true);
    try {
      await deleteJson("/pm-health/monitor/reset-baseline");
      setResetAt(null);
      setWindowMode("hours");
      await Promise.all([fetchHealth(), fetchOverview("hours"), fetchLogs()]);
    } finally {
      setResettingBaseline(false);
    }
  };

  const handleAuditScan = async () => {
    setAuditRunning(true);
    try {
      const json = await postJson<{
        scannedAt: string;
        minuteRowsScanned: number;
        hourlyRowsScanned: number;
        detectedCount: number;
        newlyLoggedCount: number;
        anomalies: AnomalyEvent[];
      }>("/pm-health/scan", {
        startDate: auditStartDate,
        endDate: auditEndDate,
        source: auditSource,
        pmId: auditPmId,
        saveBeforeReset: auditSaveBeforeReset
      });
      setAuditResult(json);
      await fetchLogs();
    } finally {
      setAuditRunning(false);
    }
  };

  const handleAckLog = async (id: string) => {
    await postJson(`/pm-health/logs/${encodeURIComponent(id)}/ack`, {});
    await fetchLogs();
  };

  const handleAckAll = async () => {
    await postJson("/pm-health/logs/ack-all", {});
    await fetchLogs();
  };

  const checklistMapRef = useRef(checklistMap);
  checklistMapRef.current = checklistMap;

  const handleUpdateChecklist = useCallback(async (pmId: string, patch: PmChecklistPatch) => {
    const token = checklistUnlockTokenRef.current;
    if (!token) {
      setUnlockModalOpen(true);
      return;
    }
    const key = pmId.trim().toUpperCase();
    const previous = checklistMapRef.current[key];
    const base = previous ?? getEmptyChecklistItem(key);
    const optimistic: PmChecklistItem = {
      ...base,
      ewonChecked: typeof patch.ewonChecked === "boolean" ? patch.ewonChecked : base.ewonChecked,
      endpointChecked: typeof patch.endpointChecked === "boolean" ? patch.endpointChecked : base.endpointChecked,
      panelLcdChecked: typeof patch.panelLcdChecked === "boolean" ? patch.panelLcdChecked : base.panelLcdChecked,
      notes: typeof patch.notes === "string" ? patch.notes : base.notes
    };

    setChecklistError(null);
    setChecklistMap((prev) => ({ ...prev, [key]: optimistic }));
    setSavingChecklistPmIds((prev) => ({ ...prev, [key]: true }));
    try {
      const json = await patchJson<{ ok: boolean; item: PmChecklistItem }>(
        `/pm-health/checklist/${encodeURIComponent(key)}`,
        patch,
        { "X-Checklist-Unlock-Token": token }
      );
      if (json?.item) {
        setChecklistMap((prev) => ({ ...prev, [key]: json.item }));
      }
    } catch (err: any) {
      // Rollback on failure
      setChecklistMap((prev) => {
        const next = { ...prev };
        if (previous) next[key] = previous;
        else delete next[key];
        return next;
      });
      const parsed = parseChecklistApiError(err);
      if (parsed.isLocked) {
        handleLockChecklist();
        setUnlockModalOpen(true);
      }
      setChecklistError(parsed.message || `Gagal menyimpan checklist untuk ${key}`);
    } finally {
      setSavingChecklistPmIds((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }, [handleLockChecklist]);

  const handleResetChecklistSingle = useCallback(async (pmId: string) => {
    const token = checklistUnlockTokenRef.current;
    if (!token) {
      setUnlockModalOpen(true);
      return;
    }
    const key = pmId.trim().toUpperCase();
    const previous = checklistMapRef.current[key];
    setChecklistError(null);
    setChecklistMap((prev) => ({ ...prev, [key]: getEmptyChecklistItem(key) }));
    setSavingChecklistPmIds((prev) => ({ ...prev, [key]: true }));
    try {
      const json = await deleteJson<{ ok: boolean; item?: PmChecklistItem }>(
        `/pm-health/checklist/${encodeURIComponent(key)}`,
        { "X-Checklist-Unlock-Token": token }
      );
      setChecklistMap((prev) => ({ ...prev, [key]: json?.item ?? getEmptyChecklistItem(key) }));
    } catch (err: any) {
      if (previous) {
        setChecklistMap((prev) => ({ ...prev, [key]: previous }));
      }
      const parsed = parseChecklistApiError(err);
      if (parsed.isLocked) {
        handleLockChecklist();
        setUnlockModalOpen(true);
      }
      setChecklistError(parsed.message || `Gagal mereset checklist ${key}`);
    } finally {
      setSavingChecklistPmIds((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }, [handleLockChecklist]);

  const handleResetChecklistAll = useCallback(async () => {
    const token = checklistUnlockTokenRef.current;
    if (!token) {
      setUnlockModalOpen(true);
      return;
    }
    const previous = checklistMapRef.current;
    setChecklistError(null);
    setChecklistMap({});
    try {
      await deleteJson("/pm-health/checklist", { "X-Checklist-Unlock-Token": token });
    } catch (err: any) {
      setChecklistMap(previous);
      const parsed = parseChecklistApiError(err);
      if (parsed.isLocked) {
        handleLockChecklist();
        setUnlockModalOpen(true);
      }
      setChecklistError(parsed.message || "Gagal mereset seluruh checklist");
    }
  }, [handleLockChecklist]);

  const checklistSummary = useMemo(() => {
    const ids = new Set<string>();
    for (const c of checklistCatalog) ids.add(c.pmId.toUpperCase());
    for (const pm of overview?.pms || []) ids.add(pm.pmId.toUpperCase());
    let complete = 0;
    for (const id of ids) {
      if (getChecklistProgress(checklistMap[id]).isComplete) complete++;
    }
    return { complete, total: ids.size };
  }, [checklistCatalog, overview?.pms, checklistMap]);

  const handleExportCsv = () => {
    const headers = [
      "Tanggal",
      "Waktu (WIB)",
      "PM ID",
      "Nama Peralatan",
      "Factory",
      "Area",
      "Sumber Tabel",
      "Jenis Anomali",
      "Waktu Sebelumnya",
      "Active Energy Sebelum (kWh)",
      "Active Energy Sesudah (kWh)",
      "Selisih (kWh)",
      "Daya Aktif (kW)",
      "Status Ack",
      "Keterangan"
    ];
    const escapeCsv = (val: unknown) => {
      const s = String(val ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = logs.map((l) => [
      l.date,
      l.time,
      l.pmId,
      l.pmName,
      l.factory,
      l.area,
      l.sourceTable,
      anomalyTypeMeta(l.type).label,
      l.prevTimestamp,
      l.prevEnergy,
      l.currEnergy,
      l.deltaEnergy,
      l.activePower ?? "",
      l.acknowledged ? "Selesai" : "Aktif",
      l.message
    ]);
    const csv = [headers, ...rows].map((r) => r.map(escapeCsv).join(",")).join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pm-anomaly-logs_${getLocalTodayIso()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Merge overview DB summaries with catalog & live 1-second endpoint telemetry so ALL 59 PMs
  // render immediately with live 28-parameter telemetry even while DB history is loading.
  const mergedPms: PmHealthSummary[] = useMemo(() => {
    const byId = new Map<string, PmHealthSummary>();

    for (const c of checklistCatalog) {
      const id = c.pmId.toUpperCase();
      const live = liveTelemetryMap[id];
      const isLiveOffline = live?.status === false;
      byId.set(id, {
        pmId: id,
        pmName: c.name,
        factory: c.factory,
        area: c.area,
        groupId: c.groupId,
        healthStatus: isLiveOffline ? "offline" : "healthy",
        statusReason: isLiveOffline ? "Koneksi endpoint offline" : "Normal",
        latestSource: null,
        lastTimestamp: live?.t_stamp || null,
        staleMinutes: null,
        isOnline: !isLiveOffline,
        latestEnergy: live?.active_energy ?? null,
        latestPowerKw: live?.active_power_total ?? null,
        latestVoltLl: live?.volt_ll ?? null,
        latestPowerFactor: live?.power_factor ?? null,
        minEnergy: null,
        maxEnergy: null,
        netDeltaEnergy: null,
        sampleCountMinute: 0,
        sampleCountHourly: 0,
        dropCount: 0,
        reboundCount: 0,
        fluctuationCount: 0,
        spikeCount: 0,
        stuckCount: 0,
        totalAnomalies: 0,
        lastAnomalyAt: null,
        lastAnomalyType: null,
        lastAnomalyDelta: null,
        sparkline: []
      });
    }

    for (const pm of overview?.pms || []) {
      byId.set(pm.pmId.toUpperCase(), pm);
    }

    for (const [rawId, live] of Object.entries(liveTelemetryMap)) {
      const id = rawId.toUpperCase();
      if (!byId.has(id)) {
        const grp = (live.group_id || "").toLowerCase();
        const factory = grp === "ew21" ? "Factory 1" : grp === "ew22" || grp === "ew23" ? "Factory 2" : "Lainnya";
        byId.set(id, {
          pmId: id,
          pmName: id,
          factory,
          area: "Power Meter",
          groupId: live.group_id || "-",
          healthStatus: live.status === false ? "offline" : "healthy",
          statusReason: live.status === false ? "Koneksi endpoint offline" : "Normal",
          latestSource: null,
          lastTimestamp: live.t_stamp || null,
          staleMinutes: null,
          isOnline: live.status !== false,
          latestEnergy: live.active_energy,
          latestPowerKw: live.active_power_total,
          latestVoltLl: live.volt_ll,
          latestPowerFactor: live.power_factor,
          minEnergy: null,
          maxEnergy: null,
          netDeltaEnergy: null,
          sampleCountMinute: 0,
          sampleCountHourly: 0,
          dropCount: 0,
          reboundCount: 0,
          fluctuationCount: 0,
          spikeCount: 0,
          stuckCount: 0,
          totalAnomalies: 0,
          lastAnomalyAt: null,
          lastAnomalyType: null,
          lastAnomalyDelta: null,
          sparkline: []
        });
      }
    }

    return Array.from(byId.values()).sort((a, b) => {
      const sa = resolveSimplePmStatus(a.healthStatus, liveTelemetryMap[a.pmId.toUpperCase()]);
      const sb = resolveSimplePmStatus(b.healthStatus, liveTelemetryMap[b.pmId.toUpperCase()]);
      if (sa !== sb) return sa === "bermasalah" ? -1 : 1;
      return a.pmId.localeCompare(b.pmId);
    });
  }, [overview?.pms, checklistCatalog, liveTelemetryMap]);

  const pmStatusStats = useMemo(() => {
    let normalCount = 0;
    let bermasalahCount = 0;
    let liveActiveCount = 0;
    for (const pm of mergedPms) {
      const liveItem = liveTelemetryMap[pm.pmId.toUpperCase()];
      if (liveItem && liveItem.status !== false) {
        liveActiveCount++;
      }
      if (resolveSimplePmStatus(pm.healthStatus, liveItem) === "bermasalah") {
        bermasalahCount++;
      } else {
        normalCount++;
      }
    }
    return {
      totalPms: mergedPms.length,
      normalCount,
      bermasalahCount,
      liveActiveCount
    };
  }, [mergedPms, liveTelemetryMap]);

  const filteredPms = useMemo(() => {
    const tokens = pmSearch
      .trim()
      .toLowerCase()
      .replace(/[-_/]+/g, " ")
      .split(/\s+/)
      .filter(Boolean);

    return mergedPms.filter((pm) => {
      const liveItem = liveTelemetryMap[pm.pmId.toUpperCase()];
      const simpleStatus = resolveSimplePmStatus(pm.healthStatus, liveItem);
      if (statusFilter !== "all" && simpleStatus !== statusFilter) return false;
      if (factoryFilter !== "all" && pm.factory !== factoryFilter) return false;
      if (tokens.length > 0) {
        const hay = `${pm.pmId} ${pm.pmId.replace("PM", "PM ")} ${pm.pmName} ${pm.factory} ${pm.area} ${pm.groupId} ${simpleStatus}`.toLowerCase();
        const clean = hay.replace(/[-_/]+/g, " ");
        if (!tokens.every((tok) => hay.includes(tok) || clean.includes(tok))) return false;
      }
      return true;
    });
  }, [mergedPms, liveTelemetryMap, statusFilter, factoryFilter, pmSearch]);

  // Strict Admin & Senior Unit Head View Guard
  if (!isAdmin) {
    return (
      <div className="space-y-5">
        <PageHeader
          title="Power Meter Monitoring"
          description="Monitoring seluruh parameter Power Meter real-time (Khusus Administrator & Senior Unit Head)"
        />
        <div className="rounded-2xl border border-rose-500/30 bg-white dark:bg-slate-900 p-8 text-center shadow-sm max-w-lg mx-auto">
          <div className="w-12 h-12 rounded-2xl bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto mb-3">
            <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
            </svg>
          </div>
          <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
            Akses Terbatas (Admin &amp; Senior Unit Head)
          </h2>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            Halaman Power Meter Monitoring hanya dapat diakses oleh akun dengan peran <strong>Administrator</strong> atau{" "}
            <strong>Senior Unit Head</strong>.
          </p>
        </div>
      </div>
    );
  }

  const summary = overview?.summary;
  const isViewingSinceReset = Boolean(windowMode === "since_reset" && resetAt);
  const selectedPmSummary = selectedPmId
    ? mergedPms.find((p) => p.pmId.toUpperCase() === selectedPmId.toUpperCase())
    : null;
  const selectedPmLive = selectedPmId ? liveTelemetryMap[selectedPmId.toUpperCase()] ?? null : null;
  const selectedPmSimpleStatus: SimplePmStatus = resolveSimplePmStatus(
    selectedPmSummary?.healthStatus,
    selectedPmLive
  );

  return (
    <div className="space-y-5">
      {/* Header + Action Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          title="Power Meter Monitoring"
          description="Monitoring seluruh parameter endpoint Power Meter secara real-time (1 detik) & status operasional"
        />

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {/* Conflict-Free 1-Second Live Telemetry Indicator & Toggle */}
          <button
            type="button"
            onClick={() => setLivePollingEnabled((prev) => !prev)}
            title={
              livePollingEnabled
                ? "Polling real-time 1 detik aktif tanpa konflik — klik untuk menjeda"
                : "Polling real-time dijeda — klik untuk mengaktifkan kembali"
            }
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-[11px] font-bold transition cursor-pointer ${
              livePollingEnabled
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25 hover:bg-emerald-500/20"
                : "bg-white dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-sky-400"
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                livePollingEnabled ? "bg-emerald-500 animate-pulse" : "bg-slate-400"
              }`}
            />
            <span>
              {livePollingEnabled
                ? liveSource === "db_fallback"
                  ? "Live (DB Fallback)"
                  : "Live 1 Detik"
                : "Live: Jeda"}
            </span>
            {liveLastTickWib && (
              <span className="font-mono tabular-nums opacity-80">
                • {liveLastTickWib.slice(11)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleResetBaselineNow()}
            disabled={resettingBaseline}
            title="Reset log lokal & mulai pantau anomali baru sejak jam sekarang ke depan"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-bold shadow-sm shadow-emerald-500/20 transition cursor-pointer"
          >
            <svg className={`w-3.5 h-3.5 ${resettingBaseline ? "animate-spin" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99" />
            </svg>
            <span>Pantau Mulai Sekarang</span>
          </button>

          <button
            type="button"
            onClick={() => setDiscoverModalOpen(true)}
            title="Pindai 3 API Ignition (EW21, EW22, EW23) untuk mendeteksi & menambahkan Power Meter baru ke database & sistem"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-sky-500 hover:from-indigo-600 hover:to-sky-600 text-white text-xs font-bold shadow-sm shadow-sky-500/20 transition cursor-pointer"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
            <span>Tambah PM Baru</span>
            {discoveredNewCount > 0 && (
              <span className="ml-0.5 inline-flex items-center justify-center px-1.5 py-0.5 rounded-full bg-emerald-400 text-slate-950 text-[10px] font-extrabold leading-none animate-pulse">
                +{discoveredNewCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleManualScanNow()}
            disabled={manualScanning || overviewLoading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-500 hover:bg-sky-600 disabled:opacity-50 text-white text-xs font-bold shadow-sm shadow-sky-500/20 transition cursor-pointer"
          >
            <svg className={`w-3.5 h-3.5 ${manualScanning || overviewLoading ? "animate-spin" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            <span>Scan</span>
          </button>

          {/* Toggle Lock / Unlock Checklist Editing (Requires Account Password) */}
          <button
            type="button"
            onClick={() => {
              if (isChecklistUnlocked) {
                handleLockChecklist();
              } else {
                handleOpenUnlockModal();
              }
            }}
            title={
              isChecklistUnlocked
                ? "Mode edit checklist (eWON, Endpoint, Panel LCD) terbuka — klik untuk mengunci kembali"
                : "Edit checklist (eWON, Endpoint, Panel LCD) terkunci — klik dan masukkan password akun untuk membuka"
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-bold transition cursor-pointer ${
              isChecklistUnlocked
                ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25"
                : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-sky-400"
            }`}
          >
            {isChecklistUnlocked ? (
              <>
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 10.5V6.75a4.5 4.5 0 119 0v3.75M3.75 21.75h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H3.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
                </svg>
                <span className="font-mono">Edit: {checklistRemainingLabel}</span>
              </>
            ) : (
              <>
                <svg className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
                </svg>
                <span>Kunci Edit</span>
              </>
            )}
          </button>
        </div>
      </div>

      {overviewError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300 flex flex-wrap items-center justify-between gap-3">
          <span>Gagal membaca database SCADA: {overviewError}</span>
          <button
            type="button"
            onClick={() => void fetchOverview()}
            className="px-3 py-1 rounded-lg bg-rose-600 text-white font-bold cursor-pointer"
          >
            Coba Lagi
          </button>
        </div>
      )}

      {/* ── Active "Pantau Mulai Sekarang" Baseline Banner ── */}
      {resetAt && (
        <div
          className={`rounded-2xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-sm ${
            isViewingSinceReset && pmStatusStats.bermasalahCount > 0
              ? "border-rose-500/35 bg-rose-500/[0.06]"
              : "border-emerald-500/30 bg-emerald-500/[0.06]"
          }`}
        >
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div
              className={`p-2 rounded-xl flex-shrink-0 ${
                isViewingSinceReset && pmStatusStats.bermasalahCount > 0
                  ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                  : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {isViewingSinceReset && pmStatusStats.bermasalahCount > 0 ? (
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                </svg>
              ) : (
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold text-slate-900 dark:text-white">
                <span>Mode Pantau Mulai Sekarang Aktif</span>
                <span className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700 font-mono text-[11px]">
                  Sejak {resetAt} WIB
                </span>
              </div>
              <p className="mt-0.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                {isViewingSinceReset && summary
                  ? pmStatusStats.bermasalahCount === 0
                    ? `Seluruh Power Meter dalam kondisi Normal sejak ${resetAt.slice(11)} WIB.`
                    : `Terdeteksi ${pmStatusStats.bermasalahCount} Power Meter bermasalah sejak ${resetAt.slice(11)} WIB.`
                  : `Log lokal hanya mencatat anomali baru setelah ${resetAt} WIB.`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isViewingSinceReset && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab("overview");
                  setWindowMode("since_reset");
                }}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
              >
                Lihat Status Sejak Reset
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleResetBaselineNow()}
              disabled={resettingBaseline}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-sky-400 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              ↺ Reset Ulang
            </button>
            <button
              type="button"
              onClick={() => void handleClearBaseline()}
              disabled={resettingBaseline}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-rose-400 hover:text-rose-600 text-[11px] font-bold text-slate-500 dark:text-slate-400 cursor-pointer"
            >
              ✕ Matikan Batas
            </button>
          </div>
        </div>
      )}

      {/* ── 3 Modern Summary KPI Cards (Total, Normal, Bermasalah) ── */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <button
          type="button"
          onClick={() => {
            setActiveTab("overview");
            setStatusFilter("all");
          }}
          className={`group text-left rounded-2xl border p-4 sm:p-5 bg-white dark:bg-slate-900 shadow-xs transition hover:border-sky-400 cursor-pointer ${
            statusFilter === "all" && activeTab === "overview"
              ? "border-sky-500/60 ring-2 ring-sky-500/12"
              : "border-slate-200/90 dark:border-slate-800"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
              Total Power Meter
            </span>
            <span className="w-7 h-7 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center text-xs font-bold">
              ⚡
            </span>
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
              {mergedPms.length > 0 ? pmStatusStats.totalPms : "—"}
            </span>
            <span className="text-[11px] font-semibold text-slate-400">unit</span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">
            {mergedPms.length > 0
              ? `${pmStatusStats.liveActiveCount}/${pmStatusStats.totalPms} endpoint aktif • 28 parameter/PM`
              : "Memuat perangkat Power Meter..."}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab("overview");
            setStatusFilter("normal");
          }}
          className={`group text-left rounded-2xl border p-4 sm:p-5 bg-white dark:bg-slate-900 shadow-xs transition hover:border-emerald-400 cursor-pointer ${
            statusFilter === "normal" && activeTab === "overview"
              ? "border-emerald-500/60 ring-2 ring-emerald-500/12"
              : "border-slate-200/90 dark:border-slate-800"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Normal</span>
            <span className="w-7 h-7 rounded-xl bg-emerald-500/10 flex items-center justify-center">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
            </span>
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {mergedPms.length > 0 ? pmStatusStats.normalCount : "—"}
            </span>
            <span className="text-[11px] font-semibold text-emerald-600/70 dark:text-emerald-400/70">
              unit normal
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">
            {isViewingSinceReset
              ? `Stabil tanpa drop energi sejak ${resetAt?.slice(11)} WIB`
              : "Koneksi endpoint & akumulasi energi stabil"}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab("overview");
            setStatusFilter("bermasalah");
          }}
          className={`group text-left rounded-2xl border p-4 sm:p-5 bg-white dark:bg-slate-900 shadow-xs transition hover:border-rose-400 cursor-pointer ${
            statusFilter === "bermasalah" && activeTab === "overview"
              ? "border-rose-500/60 ring-2 ring-rose-500/12"
              : "border-slate-200/90 dark:border-slate-800"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Bermasalah</span>
            <span className="w-7 h-7 rounded-xl bg-rose-500/10 flex items-center justify-center">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
            </span>
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold font-mono tabular-nums text-rose-600 dark:text-rose-400">
              {mergedPms.length > 0 ? pmStatusStats.bermasalahCount : "—"}
            </span>
            <span className="text-[11px] font-semibold text-rose-600/70 dark:text-rose-400/70">
              unit bermasalah
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">
            {summary
              ? `${summary.totalDropsInWindow}x drop / rollover atau koneksi offline`
              : mergedPms.length > 0
              ? "Status real-time endpoint aktif • menyinkronkan histori..."
              : "Memeriksa status Power Meter..."}
          </p>
        </button>
      </section>

      {/* ── Navigation Tabs ── */}
      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin whitespace-nowrap py-1">
        <button
          type="button"
          onClick={() => setActiveTab("overview")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
            activeTab === "overview"
              ? "bg-sky-600 dark:bg-sky-500 text-white shadow-sm shadow-sky-500/20"
              : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:border-sky-400"
          }`}
        >
          <span>Monitoring Power Meter</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("checklist")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
            activeTab === "checklist"
              ? "bg-sky-600 dark:bg-sky-500 text-white shadow-sm shadow-sky-500/20"
              : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:border-sky-400"
          }`}
        >
          <span>Checklist Verifikasi PM</span>
          {checklistSummary.total > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
                checklistSummary.complete === checklistSummary.total
                  ? "bg-emerald-500 text-white"
                  : activeTab === "checklist"
                  ? "bg-white/20 text-white"
                  : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              }`}
            >
              {checklistSummary.complete}/{checklistSummary.total}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("crosscheck")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
            activeTab === "crosscheck"
              ? "bg-indigo-600 dark:bg-indigo-500 text-white shadow-sm shadow-indigo-500/20"
              : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:border-indigo-400"
          }`}
        >
          <span>📷 Crosscheck Gambar (AI)</span>
          {Object.keys(crosscheckSummaries).length > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
                activeTab === "crosscheck"
                  ? "bg-white/20 text-white"
                  : "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
              }`}
            >
              {Object.keys(crosscheckSummaries).length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("logs")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
            activeTab === "logs"
              ? "bg-sky-600 dark:bg-sky-500 text-white shadow-sm shadow-sky-500/20"
              : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:border-sky-400"
          }`}
        >
          <span>Log Anomali &amp; Naik-Turun</span>
          {unackedCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-mono">
              {unackedCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("audit")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
            activeTab === "audit"
              ? "bg-sky-600 dark:bg-sky-500 text-white shadow-sm shadow-sky-500/20"
              : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:border-sky-400"
          }`}
        >
          <span>Audit Historis</span>
        </button>
      </div>

      {checklistError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300 flex flex-wrap items-center justify-between gap-2">
          <span>Checklist: {checklistError}</span>
          <button
            type="button"
            onClick={() => setChecklistError(null)}
            className="text-[11px] font-bold underline cursor-pointer"
          >
            Tutup
          </button>
        </div>
      )}

      {/* ══════════════════ TAB 1: POWER METER LIVE MONITORING ══════════════════ */}
      {activeTab === "overview" && (
        <section className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
              <div className="relative w-full sm:w-[260px]">
                <svg className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />
                </svg>
                <input
                  type="text"
                  value={pmSearch}
                  onChange={(e) => setPmSearch(e.target.value)}
                  placeholder="Cari PM, nama alat, atau area..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-semibold text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
                />
              </div>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as "all" | SimplePmStatus)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                <option value="all">Semua Status</option>
                <option value="normal">Normal</option>
                <option value="bermasalah">Bermasalah</option>
              </select>

              <select
                value={factoryFilter}
                onChange={(e) => setFactoryFilter(e.target.value)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                <option value="all">Semua Factory</option>
                <option value="Factory 1">Factory 1</option>
                <option value="Factory 2">Factory 2</option>
                <option value="Incoming PLN">Incoming PLN</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* View Mode Switcher: Tabel vs Kartu Live */}
              <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800/90 p-0.5 border border-slate-200/80 dark:border-slate-700/80">
                <button
                  type="button"
                  onClick={() => setViewMode("table")}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    viewMode === "table"
                      ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                  }`}
                >
                  Tabel
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("cards")}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    viewMode === "cards"
                      ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                  }`}
                >
                  Kartu Live
                </button>
              </div>

              <select
                value={windowMode === "since_reset" && resetAt ? "since_reset" : String(windowHours)}
                onChange={(e) => {
                  if (e.target.value === "since_reset") {
                    setWindowMode("since_reset");
                  } else {
                    setWindowMode("hours");
                    setWindowHours(Number(e.target.value));
                  }
                }}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                {resetAt && <option value="since_reset">Sejak Reset ({resetAt.slice(11)} WIB)</option>}
                <option value="6">6 Jam Terakhir</option>
                <option value="24">24 Jam Terakhir</option>
                <option value="72">3 Hari Terakhir</option>
                <option value="168">7 Hari Terakhir</option>
              </select>

              <select
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value as any)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                <option value="both">Tabel: Menit + Jam</option>
                <option value="electric_pm_telemetry_minute">Hanya pm_telemetry_minute</option>
                <option value="electric_pm_telemetry">Hanya pm_telemetry (Jam)</option>
              </select>
            </div>
          </div>

          {viewMode === "table" ? (
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[1120px] text-left text-xs border-collapse">
                <thead className="bg-slate-50/90 dark:bg-slate-950/70 text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200/80 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Power Meter &amp; Area</th>
                    <th className="px-3 py-3 text-right">Active Energy (kWh)</th>
                    <th className="px-3 py-3 text-right">Daya (kW / kVA)</th>
                    <th className="px-3 py-3 text-right">Tegangan L–L (V)</th>
                    <th className="px-3 py-3 text-right">Arus R / S / T (A)</th>
                    <th className="px-3 py-3 text-right">PF &amp; Freq</th>
                    <th className="px-3 py-3">
                      <span className="inline-flex items-center gap-1">
                        <span>Verifikasi</span>
                        {!isChecklistUnlocked && (
                          <button
                            type="button"
                            onClick={handleOpenUnlockModal}
                            title="Terkunci — klik untuk membuka kunci edit status eWON, Endpoint, dan Panel LCD"
                            className="text-slate-400 hover:text-sky-600 cursor-pointer"
                            aria-label="Buka kunci verifikasi PM"
                          >
                            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
                            </svg>
                          </button>
                        )}
                      </span>
                    </th>
                    <th className="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody translate="no" className="notranslate divide-y divide-slate-100 dark:divide-slate-800/80">
                  {overviewLoading && mergedPms.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-14 text-center text-slate-400 font-semibold">
                        Memuat data real-time seluruh Power Meter...
                      </td>
                    </tr>
                  ) : filteredPms.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-14 text-center text-slate-400 font-semibold">
                        Tidak ada Power Meter yang cocok dengan filter.
                      </td>
                    </tr>
                  ) : (
                    filteredPms.map((pm) => {
                      const pmKey = pm.pmId.toUpperCase();
                      const live = liveTelemetryMap[pmKey];
                      const simpleStatus = resolveSimplePmStatus(pm.healthStatus, live);
                      const sMeta = simpleStatusMeta(simpleStatus);
                      const isExpanded = Boolean(expandedPmIds[pmKey]);
                      const chk = checklistMap[pmKey] ?? getEmptyChecklistItem(pmKey);
                      const chkSaving = Boolean(savingChecklistPmIds[pmKey]);

                      const energyVal = live?.active_energy ?? pm.latestEnergy;
                      const kwVal = live?.active_power_total ?? pm.latestPowerKw;
                      const kvaVal = live?.apparent_power_total ?? null;
                      const kvarVal = live?.reactive_power_total ?? null;
                      const vllVal = live?.volt_ll ?? pm.latestVoltLl;
                      const pfVal = normalizePfDisplay(live?.power_factor ?? pm.latestPowerFactor);
                      const freqVal = live?.frequency ?? null;

                      return (
                        <Fragment key={pm.pmId}>
                          <tr
                            onClick={() => toggleExpandPm(pm.pmId)}
                            className={`transition cursor-pointer ${
                              simpleStatus === "bermasalah"
                                ? "bg-rose-500/[0.035] hover:bg-rose-500/[0.075]"
                                : isExpanded
                                ? "bg-sky-500/[0.04]"
                                : "hover:bg-slate-50/90 dark:hover:bg-slate-800/40"
                            }`}
                          >
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-bold ${sMeta.badgeClass}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${sMeta.dotClass}`} />
                                {sMeta.label}
                              </span>
                            </td>

                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2">
                                <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-[11px] font-extrabold text-slate-800 dark:text-slate-100">
                                  {pm.pmId}
                                </span>
                                <span className="font-bold text-slate-800 dark:text-slate-100">
                                  {pm.pmName}
                                </span>
                                {isAdmin && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openEditPmModal(pm);
                                    }}
                                    title={`Edit nama, factory, area, atau model ${pm.pmId}`}
                                    className="p-1 rounded-md text-slate-400 hover:text-sky-600 dark:hover:text-sky-400 hover:bg-sky-500/10 transition cursor-pointer shrink-0"
                                  >
                                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                                      <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125" />
                                    </svg>
                                  </button>
                                )}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                                <span>
                                  {pm.factory} • {pm.area}
                                </span>
                                {simpleStatus === "bermasalah" && (
                                  <span className="px-1.5 py-0.2 rounded bg-rose-500/12 text-rose-700 dark:text-rose-300 font-mono text-[10px] font-bold">
                                    {live?.status === false
                                      ? "Endpoint Offline"
                                      : pm.dropCount > 0 || pm.reboundCount > 0
                                      ? `${pm.dropCount}x Drop${pm.reboundCount > 0 ? ` • ${pm.reboundCount}x Rebound` : ""}`
                                      : "Offline / Data Berhenti"}
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                              <div className="font-bold text-slate-900 dark:text-white">
                                {fmtNumber(energyVal, 2)}
                              </div>
                              <div className="mt-0.5 flex items-center justify-end gap-2">
                                {pm.netDeltaEnergy !== null && (
                                  <span
                                    className={`text-[10px] font-semibold ${
                                      pm.netDeltaEnergy < 0
                                        ? "text-rose-500"
                                        : "text-emerald-600 dark:text-emerald-400"
                                    }`}
                                  >
                                    {fmtDelta(pm.netDeltaEnergy)}
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                              <div className="font-bold text-slate-800 dark:text-slate-100">
                                {fmtNumber(kwVal, 2)} <span className="text-[10px] font-semibold text-slate-400">kW</span>
                              </div>
                              <div className="text-[10px] text-slate-400">
                                {fmtNumber(kvaVal, 1)} kVA • {fmtNumber(kvarVal, 1)} kVAR
                              </div>
                            </td>

                            <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                              <div className="font-bold text-slate-800 dark:text-slate-100">
                                {formatVoltCompact(vllVal)} <span className="text-[10px] font-semibold text-slate-400">V</span>
                              </div>
                              <div className="text-[10px] text-slate-400">
                                {formatVoltCompact(live?.volt_ab)} / {formatVoltCompact(live?.volt_bc)} / {formatVoltCompact(live?.volt_ca)}
                              </div>
                            </td>

                            <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                              <div className="font-semibold text-slate-800 dark:text-slate-200 text-[11px]">
                                {fmtNumber(live?.current_a, 1)} / {fmtNumber(live?.current_b, 1)} / {fmtNumber(live?.current_c, 1)}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                Unb: V {fmtNumber(live?.voltage_unbalance, 1)}% • I {fmtNumber(live?.current_unbalance, 1)}%
                              </div>
                            </td>

                            <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                              <div className="font-bold text-slate-800 dark:text-slate-100">
                                {fmtNumber(pfVal, 3)}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                {fmtNumber(freqVal, 2)} Hz
                              </div>
                            </td>

                            <td
                              className="px-3 py-3 whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center gap-1">
                                {(
                                  [
                                    { key: "ewonChecked", short: "eWON", full: "Cek PM dengan eWON", val: chk.ewonChecked },
                                    { key: "endpointChecked", short: "EP", full: "Cek PM dengan Endpoint", val: chk.endpointChecked },
                                    { key: "panelLcdChecked", short: "LCD", full: "Cek PM dengan Panel LCD", val: chk.panelLcdChecked }
                                  ] as const
                                ).map((chip) => (
                                  <button
                                    key={chip.key}
                                    type="button"
                                    disabled={chkSaving}
                                    title={
                                      !isChecklistUnlocked
                                        ? `${chip.full}: ${chip.val ? "Sudah sesuai" : "Belum dicek"} (Terkunci — klik untuk buka kunci)`
                                        : `${chip.full}: ${chip.val ? "Sudah sesuai" : "Belum dicek"} (klik untuk toggle)`
                                    }
                                    onClick={() => {
                                      if (!isChecklistUnlocked) {
                                        handleOpenUnlockModal();
                                        return;
                                      }
                                      void handleUpdateChecklist(pm.pmId, { [chip.key]: !chip.val });
                                    }}
                                    className={`px-1.5 py-0.5 rounded-md border font-mono text-[10px] font-bold transition cursor-pointer disabled:opacity-50 ${
                                      !isChecklistUnlocked
                                        ? chip.val
                                          ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-700/80 dark:text-emerald-300/80 hover:border-sky-400"
                                          : "bg-slate-100/70 dark:bg-slate-800/60 border-slate-200/80 dark:border-slate-700/80 text-slate-400 hover:border-sky-400 hover:text-sky-600"
                                        : chip.val
                                        ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25"
                                        : "bg-slate-100/80 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-400 hover:border-sky-400 hover:text-sky-600 dark:hover:text-sky-300"
                                    }`}
                                  >
                                    {chip.val ? "✓ " : ""}
                                    {chip.short}
                                  </button>
                                ))}
                              </div>
                            </td>

                            <td
                              className="px-4 py-3 text-right whitespace-nowrap space-x-1.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => toggleExpandPm(pm.pmId)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
                                  isExpanded
                                    ? "border-sky-500 bg-sky-500/12 text-sky-700 dark:text-sky-300"
                                    : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:border-sky-400 hover:text-sky-600"
                                }`}
                                title="Tampilkan semua 28 parameter live endpoint untuk PM ini"
                              >
                                <span>28 Param</span>
                                <span className={`inline-block transition-transform ${isExpanded ? "rotate-180" : ""}`}>
                                  ▾
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenCrosscheckForPm(pm.pmId)}
                                title={`Crosscheck parameter ${pm.pmId} dengan foto LCD / eWON / Endpoint`}
                                className="px-2 py-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold transition cursor-pointer"
                              >
                                📷{crosscheckSummaries[pmKey]?.imageCount ? ` ${crosscheckSummaries[pmKey].imageCount}` : ""}
                              </button>
                              <button
                                type="button"
                                onClick={() => setSelectedPmId(pm.pmId)}
                                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-400 hover:text-sky-600 dark:hover:text-sky-400 text-[11px] font-bold transition cursor-pointer"
                              >
                                Grafik
                              </button>
                            </td>
                          </tr>

                          {isExpanded && (
                            <tr className="bg-slate-50/40 dark:bg-slate-950/30">
                              <td colSpan={9} className="px-4 py-3">
                                <PmLiveParametersPanel
                                  pmId={pm.pmId}
                                  pmName={pm.pmName}
                                  liveItem={live}
                                  status={simpleStatus}
                                  liveSource={liveSource}
                                  compact
                                />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            /* Modern Card Grid View (All PMs + Live 1-Second Parameters) */
            <div translate="no" className="notranslate p-4">
              {overviewLoading && mergedPms.length === 0 ? (
                <div className="py-14 text-center text-xs text-slate-400 font-semibold">
                  Memuat data real-time seluruh Power Meter...
                </div>
              ) : filteredPms.length === 0 ? (
                <div className="py-14 text-center text-xs text-slate-400 font-semibold">
                  Tidak ada Power Meter yang cocok dengan filter.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                  {filteredPms.map((pm) => {
                    const pmKey = pm.pmId.toUpperCase();
                    const live = liveTelemetryMap[pmKey];
                    const simpleStatus = resolveSimplePmStatus(pm.healthStatus, live);
                    const sMeta = simpleStatusMeta(simpleStatus);
                    const isExpanded = Boolean(expandedPmIds[pmKey]);

                    const energyVal = live?.active_energy ?? pm.latestEnergy;
                    const kwVal = live?.active_power_total ?? pm.latestPowerKw;
                    const vllVal = live?.volt_ll ?? pm.latestVoltLl;
                    const pfVal = normalizePfDisplay(live?.power_factor ?? pm.latestPowerFactor);
                    const freqVal = live?.frequency ?? null;

                    return (
                      <div
                        key={pm.pmId}
                        className={`rounded-2xl border p-4 transition flex flex-col gap-3 ${
                          simpleStatus === "bermasalah"
                            ? "border-rose-500/35 bg-rose-500/[0.025] dark:bg-rose-500/[0.04]"
                            : "border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900/90 hover:border-sky-400/70"
                        } ${isExpanded ? "md:col-span-2 xl:col-span-3" : ""}`}
                      >
                        {/* Card Top */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-[11px] font-extrabold text-slate-800 dark:text-slate-100">
                                {pm.pmId}
                              </span>
                              <span className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                                {pm.pmName}
                              </span>
                              {isAdmin && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openEditPmModal(pm);
                                  }}
                                  title={`Edit nama ${pm.pmId}`}
                                  className="p-1 rounded-md text-slate-400 hover:text-sky-600 dark:hover:text-sky-400 hover:bg-sky-500/10 transition cursor-pointer shrink-0"
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125" />
                                  </svg>
                                </button>
                              )}
                            </div>
                            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {pm.factory} • {pm.area}
                            </p>
                          </div>

                          <span
                            className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[10px] font-extrabold ${sMeta.badgeClass}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${sMeta.dotClass}`} />
                            {sMeta.label}
                          </span>
                        </div>

                        {/* Quick 6-Metric Live Grid */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800/80 px-2.5 py-2">
                            <div className="text-[10px] font-semibold text-slate-400">Active Energy</div>
                            <div className="mt-0.5 font-mono tabular-nums text-xs font-extrabold text-slate-900 dark:text-white truncate">
                              {fmtNumber(energyVal, 2)} <span className="text-[10px] font-normal text-slate-400">kWh</span>
                            </div>
                          </div>
                          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800/80 px-2.5 py-2">
                            <div className="text-[10px] font-semibold text-slate-400">Active Power</div>
                            <div className="mt-0.5 font-mono tabular-nums text-xs font-extrabold text-sky-700 dark:text-sky-300 truncate">
                              {fmtNumber(kwVal, 2)} <span className="text-[10px] font-normal text-slate-400">kW</span>
                            </div>
                          </div>
                          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800/80 px-2.5 py-2">
                            <div className="text-[10px] font-semibold text-slate-400">Volt L–L</div>
                            <div className="mt-0.5 font-mono tabular-nums text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                              {formatVoltCompact(vllVal)} <span className="text-[10px] font-normal text-slate-400">V</span>
                            </div>
                          </div>
                          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800/80 px-2.5 py-2">
                            <div className="text-[10px] font-semibold text-slate-400">Arus R / S / T</div>
                            <div className="mt-0.5 font-mono tabular-nums text-[11px] font-bold text-slate-800 dark:text-slate-100 truncate">
                              {fmtNumber(live?.current_a, 1)} / {fmtNumber(live?.current_b, 1)} / {fmtNumber(live?.current_c, 1)} A
                            </div>
                          </div>
                          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800/80 px-2.5 py-2">
                            <div className="text-[10px] font-semibold text-slate-400">Power Factor</div>
                            <div className="mt-0.5 font-mono tabular-nums text-xs font-bold text-slate-800 dark:text-slate-100">
                              {fmtNumber(pfVal, 3)}
                            </div>
                          </div>
                          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800/80 px-2.5 py-2">
                            <div className="text-[10px] font-semibold text-slate-400">Frekuensi</div>
                            <div className="mt-0.5 font-mono tabular-nums text-xs font-bold text-slate-800 dark:text-slate-100">
                              {fmtNumber(freqVal, 2)} <span className="text-[10px] font-normal text-slate-400">Hz</span>
                            </div>
                          </div>
                        </div>

                        {isExpanded && (
                          <PmLiveParametersPanel
                            pmId={pm.pmId}
                            liveItem={live}
                            status={simpleStatus}
                            liveSource={liveSource}
                            compact
                          />
                        )}

                        {/* Card Footer */}
                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <PmMiniSparkline points={pm.sparkline} status={pm.healthStatus} />
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => toggleExpandPm(pm.pmId)}
                              className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
                                isExpanded
                                  ? "border-sky-500 bg-sky-500/12 text-sky-700 dark:text-sky-300"
                                  : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:border-sky-400"
                              }`}
                            >
                              {isExpanded ? "Tutup ▴" : "28 Param ▾"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenCrosscheckForPm(pm.pmId)}
                              className="px-2 py-1 rounded-lg border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold cursor-pointer"
                            >
                              📷
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedPmId(pm.pmId)}
                              className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-400 text-[11px] font-bold cursor-pointer"
                            >
                              Grafik
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>
              Menampilkan {filteredPms.length} dari {pmStatusStats.totalPms} Power Meter • Klik baris atau <strong>28 Param</strong> untuk melihat seluruh parameter live endpoint
            </span>
            <span className="font-mono">
              {liveLastTickWib ? `Update live: ${liveLastTickWib} WIB` : "Menghubungkan live telemetry..."}
            </span>
          </div>
        </section>
      )}

      {/* ══════════════════ TAB 2: PM VERIFICATION CHECKLIST ══════════════════ */}
      {activeTab === "checklist" && (
        <PmChecklistPanel
          pms={overview?.pms || []}
          catalog={checklistCatalog}
          checklistMap={checklistMap}
          crosscheckSummaries={crosscheckSummaries}
          savingPmIds={savingChecklistPmIds}
          loading={checklistLoading}
          isUnlocked={isChecklistUnlocked}
          remainingLabel={checklistRemainingLabel}
          onRequestUnlock={handleOpenUnlockModal}
          onLock={handleLockChecklist}
          onUpdateChecklist={handleUpdateChecklist}
          onResetSingle={handleResetChecklistSingle}
          onResetAll={handleResetChecklistAll}
          onInspectPm={(pmId) => setSelectedPmId(pmId)}
          onOpenCrosscheck={handleOpenCrosscheckForPm}
        />
      )}

      {/* ══════════════════ TAB 3: MULTI-IMAGE AI CROSSCHECK ══════════════════ */}
      {activeTab === "crosscheck" && (
        <PmCrosscheckPanel
          pms={overview?.pms || []}
          catalog={checklistCatalog}
          selectedPmId={crosscheckPmId}
          onSelectPmId={(pmId) => setCrosscheckPmId(pmId)}
          summaries={crosscheckSummaries}
          onSummaryUpdated={handleCrosscheckSummaryUpdated}
          checklistMap={checklistMap}
          isChecklistUnlocked={isChecklistUnlocked}
          checklistRemainingLabel={checklistRemainingLabel}
          onRequestUnlock={handleOpenUnlockModal}
          onUpdateChecklist={handleUpdateChecklist}
          onInspectPm={(pmId) => setSelectedPmId(pmId)}
        />
      )}

      {/* ══════════════════ TAB 2: ANOMALY LOGS ══════════════════ */}
      {activeTab === "logs" && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-[240px]">
                <svg className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />
                </svg>
                <input
                  type="text"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Cari PM / Area / Keterangan..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-semibold text-slate-800 dark:text-slate-100"
                />
              </div>

              <select
                value={logTypeFilter}
                onChange={(e) => setLogTypeFilter(e.target.value as any)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                <option value="all">Semua Jenis</option>
                <option value="ENERGY_DECREASE">Energi Turun / Mundur</option>
                <option value="ROLLOVER_16BIT">Rollover 16-bit (65.535)</option>
                <option value="DROP_TO_ZERO">Drop ke 0</option>
                <option value="REBOUND_AFTER_DROP">Rebound Naik-Turun</option>
                <option value="NEGATIVE_ENERGY">Nilai Negatif</option>
                <option value="ENERGY_SPIKE">Lonjakan Ekstrem</option>
                <option value="ENERGY_STUCK">Energi Stuck</option>
              </select>

              <select
                value={logSourceFilter}
                onChange={(e) => setLogSourceFilter(e.target.value as any)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                <option value="both">Semua Tabel</option>
                <option value="electric_pm_telemetry_minute">pm_telemetry_minute</option>
                <option value="electric_pm_telemetry">pm_telemetry</option>
              </select>

              <select
                value={logAckFilter}
                onChange={(e) => setLogAckFilter(e.target.value as any)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                <option value="all">Semua Status</option>
                <option value="open">Belum Ditandai</option>
                <option value="acked">Sudah Ditandai</option>
              </select>

              <input
                type="date"
                value={logStartDate}
                onChange={(e) => setLogStartDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200"
              />
              <input
                type="date"
                value={logEndDate}
                onChange={(e) => setLogEndDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={logs.length === 0}
                className="px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
              >
                Export CSV
              </button>
              <button
                type="button"
                onClick={() => void handleAckAll()}
                disabled={unackedCount === 0}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-400 disabled:opacity-40 text-xs font-bold cursor-pointer"
              >
                Tandai Semua
              </button>
              <button
                type="button"
                onClick={() => void handleResetBaselineNow()}
                disabled={resettingBaseline}
                className="px-3 py-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 disabled:opacity-40 text-xs font-bold cursor-pointer"
              >
                Reset &amp; Pantau Mulai Sekarang
              </button>
            </div>
          </div>

          <div className="overflow-x-auto scrollbar-thin">
            <table className="w-full min-w-[960px] text-left text-xs border-collapse">
              <thead className="bg-slate-50 dark:bg-slate-950/70 text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">Tanggal</th>
                  <th className="px-4 py-3">Waktu (WIB)</th>
                  <th className="px-4 py-3">PM &amp; Area</th>
                  <th className="px-4 py-3">Tabel Sumber</th>
                  <th className="px-4 py-3">Jenis Anomali</th>
                  <th className="px-4 py-3 text-right">Sebelum → Sesudah (kWh)</th>
                  <th className="px-4 py-3 text-right">Selisih (Δ)</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody translate="no" className="notranslate divide-y divide-slate-100 dark:divide-slate-800/80">
                {logsLoading ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-12 text-center text-slate-400 font-semibold">
                      Memuat log anomali lokal...
                    </td>
                  </tr>
                ) : logs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-12 text-center font-semibold">
                      {resetAt ? (
                        <span className="text-emerald-600 dark:text-emerald-400">
                          ✓ Belum ada anomali baru yang terdeteksi sejak reset ({resetAt} WIB).
                        </span>
                      ) : (
                        <span className="text-slate-400">Tidak ada log anomali untuk filter saat ini.</span>
                      )}
                    </td>
                  </tr>
                ) : (
                  logs.map((ev) => {
                    const meta = anomalyTypeMeta(ev.type);
                    return (
                      <tr
                        key={ev.id}
                        className={`transition ${
                          ev.acknowledged
                            ? "opacity-70 hover:opacity-100 hover:bg-slate-50 dark:hover:bg-slate-800/30"
                            : "hover:bg-rose-500/[0.06]"
                        }`}
                      >
                        <td className="px-4 py-3 font-mono font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                          {ev.date}
                        </td>
                        <td className="px-4 py-3 font-mono font-extrabold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                          {ev.time}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-700 dark:text-sky-300 font-mono text-[11px] font-extrabold">
                              {ev.pmId}
                            </span>
                            <span className="font-bold text-slate-800 dark:text-slate-100">
                              {ev.pmName}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {ev.factory} • {ev.area}
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-[10px] font-bold text-slate-600 dark:text-slate-300">
                            {sourceTableShort(ev.sourceTable)}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-bold ${meta.badgeClass}`}>
                            {meta.shortLabel}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono whitespace-nowrap">
                          <span className="text-slate-500">{fmtNumber(ev.prevEnergy, 2)}</span>
                          <span className="mx-1.5 text-slate-400">→</span>
                          <span className="font-bold text-slate-900 dark:text-white">{fmtNumber(ev.currEnergy, 2)}</span>
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-extrabold whitespace-nowrap ${
                            ev.deltaEnergy < 0
                              ? "text-rose-600 dark:text-rose-400"
                              : "text-amber-600 dark:text-amber-400"
                          }`}
                        >
                          {fmtDelta(ev.deltaEnergy)}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedPmId(ev.pmId)}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-400 text-[11px] font-bold cursor-pointer"
                          >
                            Grafik
                          </button>
                          {!ev.acknowledged ? (
                            <button
                              type="button"
                              onClick={() => void handleAckLog(ev.id)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 text-[11px] font-bold cursor-pointer"
                            >
                              Selesai
                            </button>
                          ) : (
                            <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">✓</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>
              Menampilkan {logs.length} dari {logsTotal} log anomali lokal
              {resetAt ? ` (batas aktif: sejak ${resetAt} WIB)` : ""}
            </span>
            <span>Log disimpan lokal di server (tanpa menulis ke database SCADA)</span>
          </div>
        </section>
      )}

      {/* ══════════════════ TAB 3: HISTORICAL AUDIT SCAN ══════════════════ */}
      {activeTab === "audit" && (
        <section className="space-y-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
              Audit Historis Active Energy Power Meter
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Pindai rentang tanggal tertentu secara langsung (read-only) dari tabel{" "}
              <code className="font-mono text-sky-600 dark:text-sky-400">electric_pm_telemetry</code> dan{" "}
              <code className="font-mono text-sky-600 dark:text-sky-400">electric_pm_telemetry_minute</code> untuk melihat
              riwayat kejadian nilai kWh naik-turun tanpa mengganggu batas pantau live.
            </p>

            <div className="mt-4 flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Tanggal Mulai</label>
                <input
                  type="date"
                  value={auditStartDate}
                  onChange={(e) => setAuditStartDate(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Tanggal Akhir</label>
                <input
                  type="date"
                  value={auditEndDate}
                  onChange={(e) => setAuditEndDate(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Sumber Tabel</label>
                <select
                  value={auditSource}
                  onChange={(e) => setAuditSource(e.target.value as any)}
                  className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100"
                >
                  <option value="both">Keduanya (Menit &amp; Jam)</option>
                  <option value="electric_pm_telemetry_minute">electric_pm_telemetry_minute</option>
                  <option value="electric_pm_telemetry">electric_pm_telemetry</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Target PM</label>
                <select
                  value={auditPmId}
                  onChange={(e) => setAuditPmId(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100"
                >
                  <option value="all">Semua Power Meter</option>
                  {mergedPms.map((pm) => (
                    <option key={pm.pmId} value={pm.pmId}>
                      {pm.pmId} — {pm.pmName}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => void handleAuditScan()}
                disabled={auditRunning}
                className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-600 disabled:opacity-50 text-white text-xs font-extrabold shadow-sm cursor-pointer"
              >
                {auditRunning ? "Memindai..." : "Mulai Pindai Database"}
              </button>
            </div>

            {resetAt && (
              <label className="mt-3 inline-flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={auditSaveBeforeReset}
                  onChange={(e) => setAuditSaveBeforeReset(e.target.checked)}
                  className="rounded border-slate-300 text-sky-500 focus:ring-sky-500"
                />
                <span>Simpan juga temuan sebelum waktu reset ({resetAt}) ke Log Lokal</span>
              </label>
            )}
          </div>

          {auditResult && (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Hasil Pindai ({auditResult.detectedCount} anomali ditemukan • {auditResult.newlyLoggedCount} dicatat ke log)
                  </h3>
                  <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                    Dipindai: {auditResult.minuteRowsScanned.toLocaleString("id-ID")} baris menit &amp;{" "}
                    {auditResult.hourlyRowsScanned.toLocaleString("id-ID")} baris jam pada {auditResult.scannedAt} WIB
                  </p>
                </div>
              </div>

              {auditResult.anomalies.length === 0 ? (
                <div className="p-8 text-center text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  Seluruh Power Meter pada rentang tanggal tersebut memiliki akumulasi active_energy yang konsisten naik.
                </div>
              ) : (
                <div className="overflow-x-auto scrollbar-thin">
                  <table className="w-full min-w-[820px] text-left text-xs border-collapse">
                    <thead className="bg-slate-50 dark:bg-slate-950/70 text-[10px] uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5">Tanggal</th>
                        <th className="px-4 py-2.5">Waktu</th>
                        <th className="px-4 py-2.5">PM &amp; Area</th>
                        <th className="px-4 py-2.5">Sumber</th>
                        <th className="px-4 py-2.5">Jenis Masalah</th>
                        <th className="px-4 py-2.5 text-right">Sebelum → Sesudah (kWh)</th>
                        <th className="px-4 py-2.5 text-right">Selisih (Δ)</th>
                      </tr>
                    </thead>
                    <tbody translate="no" className="notranslate divide-y divide-slate-100 dark:divide-slate-800">
                      {auditResult.anomalies.map((ev) => {
                        const meta = anomalyTypeMeta(ev.type);
                        return (
                          <tr
                            key={ev.id}
                            onClick={() => setSelectedPmId(ev.pmId)}
                            className="hover:bg-rose-500/5 cursor-pointer"
                          >
                            <td className="px-4 py-2.5 font-mono font-bold">{ev.date}</td>
                            <td className="px-4 py-2.5 font-mono font-bold text-rose-600 dark:text-rose-400">
                              {ev.time}
                            </td>
                            <td className="px-4 py-2.5">
                              <span className="font-mono font-extrabold text-sky-600 dark:text-sky-400 mr-1.5">
                                {ev.pmId}
                              </span>
                              <span className="font-bold">{ev.pmName}</span>
                              <span className="text-slate-400 ml-1.5">({ev.area})</span>
                            </td>
                            <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">
                              {sourceTableShort(ev.sourceTable)}
                            </td>
                            <td className="px-4 py-2.5">
                              <span className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-bold ${meta.badgeClass}`}>
                                {meta.shortLabel}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono">
                              {fmtNumber(ev.prevEnergy, 2)} → <strong>{fmtNumber(ev.currEnergy, 2)}</strong>
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono font-extrabold text-rose-600 dark:text-rose-400">
                              {fmtDelta(ev.deltaEnergy)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Detail Chart & Live 28-Parameter Modal */}
      <PmHealthDetailModal
        pmId={selectedPmId}
        initialHours={windowHours}
        initialSinceReset={isViewingSinceReset}
        resetAt={resetAt}
        isDark={isDark}
        liveItem={selectedPmLive}
        liveSource={liveSource}
        pmSimpleStatus={selectedPmSimpleStatus}
        checklist={
          selectedPmId
            ? checklistMap[selectedPmId.toUpperCase()] ?? getEmptyChecklistItem(selectedPmId.toUpperCase())
            : undefined
        }
        checklistSaving={selectedPmId ? Boolean(savingChecklistPmIds[selectedPmId.toUpperCase()]) : false}
        checklistUnlocked={isChecklistUnlocked}
        checklistRemainingLabel={checklistRemainingLabel}
        onRequestChecklistUnlock={handleOpenUnlockModal}
        onLockChecklist={handleLockChecklist}
        onUpdateChecklist={handleUpdateChecklist}
        onOpenCrosscheck={handleOpenCrosscheckForPm}
        onClose={handleCloseDetailModal}
      />

      {/* Password Unlock Modal for PM Verification Checklist */}
      <PmChecklistUnlockModal
        open={unlockModalOpen}
        userName={currentUser?.name || "Admin"}
        userIdentifier={currentUser?.username || currentUser?.email || ""}
        onUnlocked={handleUnlockedChecklist}
        onClose={handleCloseUnlockModal}
      />

      {/* Master PM Auto-Discovery & Onboarding Modal (EW21 / EW22 / EW23) */}
      <PmDiscoverRegisterModal
        open={discoverModalOpen}
        onClose={() => setDiscoverModalOpen(false)}
        onRegistered={(_registeredCount, remainingNewCount) => {
          setDiscoveredNewCount(remainingNewCount);
          void Promise.all([
            fetchChecklist(true),
            fetchHealth(),
            fetchOverview(undefined, { silent: false }),
            fetchLogs(true)
          ]);
        }}
      />

      {/* Edit Power Meter Identity Modal (Nama, Factory, Area, Model) */}
      <PmEditIdentityModal
        target={editPmTarget}
        onClose={() => setEditPmTarget(null)}
        onSaved={(updatedCatalog) => {
          if (updatedCatalog.length > 0) {
            setChecklistCatalog(updatedCatalog);
          }
          void Promise.all([
            fetchChecklist(true),
            fetchOverview(undefined, { silent: false })
          ]);
        }}
      />
    </div>
  );
}
