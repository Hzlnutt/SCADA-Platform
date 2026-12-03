import { create } from "zustand";
import { getJson } from "../services/api.client";

export interface LiveUsdIdrData {
  base: "USD";
  quote: "IDR";
  rate: number;
  previousRate: number | null;
  change: number;
  changePercent: number;
  direction: "up" | "down" | "flat";
  rateDate: string;
  source: string;
  isRealtime?: boolean;
  marketTime?: string;
  fetchedAt: string;
}

export interface LiveUsdIdrResponse {
  success: boolean;
  data: LiveUsdIdrData;
}

interface CurrencyState {
  rate: number | null;
  previousRate: number | null;
  change: number;
  changePercent: number;
  direction: "up" | "down" | "flat";
  rateDate: string | null;
  source: string | null;
  isRealtime: boolean;
  marketTime: string | null;
  fetchedAt: string | null;
  loading: boolean;
  lastFetchedMs: number;
  setLivePayload: (data: LiveUsdIdrData) => void;
  fetchUsdIdr: (force?: boolean) => Promise<void>;
}

const CLIENT_TTL_MS = 55 * 1000; // 55 seconds — matches 1-minute backend live tick
let inflightRequest: Promise<void> | null = null;

export const useCurrencyStore = create<CurrencyState>((set, get) => ({
  rate: null,
  previousRate: null,
  change: 0,
  changePercent: 0,
  direction: "flat",
  rateDate: null,
  source: null,
  isRealtime: false,
  marketTime: null,
  fetchedAt: null,
  loading: false,
  lastFetchedMs: 0,
  setLivePayload: (data) => {
    if (!data || typeof data.rate !== "number" || !Number.isFinite(data.rate)) return;
    set({
      rate: data.rate,
      previousRate: data.previousRate ?? null,
      change: Number(data.change) || 0,
      changePercent: Number(data.changePercent) || 0,
      direction: data.direction || "flat",
      rateDate: data.rateDate || null,
      source: data.source || null,
      isRealtime: Boolean(data.isRealtime),
      marketTime: data.marketTime || null,
      fetchedAt: data.fetchedAt || null,
      lastFetchedMs: Date.now()
    });
  },
  fetchUsdIdr: async (force = false) => {
    const state = get();
    if (!force && state.rate !== null && Date.now() - state.lastFetchedMs < CLIENT_TTL_MS) {
      return;
    }
    if (inflightRequest && !force) {
      return inflightRequest;
    }

    inflightRequest = (async () => {
      set({ loading: true });
      try {
        const suffix = force ? `?force=true&_t=${Date.now()}` : `?_t=${Date.now()}`;
        const res = await getJson<LiveUsdIdrResponse>(`/currency/usd-idr${suffix}`);
        if (res?.data && typeof res.data.rate === "number" && Number.isFinite(res.data.rate)) {
          get().setLivePayload(res.data);
        }
      } catch {
        // Keep last known live rate if network temporarily hiccups
      } finally {
        set({ loading: false });
        inflightRequest = null;
      }
    })();

    return inflightRequest;
  }
}));
