import { create } from "zustand";

export interface BigDataMonthlyDraftState {
  rows: any[];
  deletedKeys: Array<{ year: number; month: number }>;
}

export interface BigDataCepDraftState {
  rows: any[];
  deletedIds: number[];
}

// Shared in-flight autosave tracker so dashboards / tabs navigated to immediately after editing
// await the outgoing flush before fetching fresh data from PostgreSQL.
const pendingBigDataSaves = new Set<Promise<unknown>>();

export function trackBigDataSave<T>(promise: Promise<T>): Promise<T> {
  const settled = promise.finally(() => {
    pendingBigDataSaves.delete(settled);
  });
  pendingBigDataSaves.add(settled);
  return promise;
}

export async function waitForPendingBigDataSaves(): Promise<void> {
  if (pendingBigDataSaves.size === 0) return;
  await Promise.allSettled(Array.from(pendingBigDataSaves));
}

interface BigDataEditState {
  /** Whether inline Excel editing is unlocked across all /big-data* pages (NO auto-timeout). */
  editingEnabled: boolean;
  unlockedBy: string | null;
  monthlyDraft: BigDataMonthlyDraftState | null;
  cepDraft: BigDataCepDraftState | null;
  unlock: (actorName: string) => void;
  lock: () => void;
  setMonthlyDraft: (draft: BigDataMonthlyDraftState | null) => void;
  setCepDraft: (draft: BigDataCepDraftState | null) => void;
}

/**
 * Holds password-verified "Enable Editing" state and in-session fallback drafts
 * for the Big Data section. Stays enabled indefinitely while navigating between /big-data,
 * /big-data/dashboard-2, /big-data/program-cep, and /big-data/input-data. Automatically locked
 * ONLY when:
 *   1. User clicks "Done", OR
 *   2. User navigates outside /big-data* (handled in AppLayout — pending edits auto-save first), OR
 *   3. User refreshes/closes the tab or logs out.
 */
export const useBigDataEditStore = create<BigDataEditState>((set) => ({
  editingEnabled: false,
  unlockedBy: null,
  monthlyDraft: null,
  cepDraft: null,
  unlock: (actorName) =>
    set({
      editingEnabled: true,
      unlockedBy: actorName || "Admin"
    }),
  lock: () =>
    set({
      editingEnabled: false,
      unlockedBy: null,
      monthlyDraft: null,
      cepDraft: null
    }),
  setMonthlyDraft: (monthlyDraft) => set({ monthlyDraft }),
  setCepDraft: (cepDraft) => set({ cepDraft })
}));
