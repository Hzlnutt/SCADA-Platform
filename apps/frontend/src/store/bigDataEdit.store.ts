import { create } from "zustand";

export interface BigDataMonthlyDraftState {
  rows: any[];
  deletedKeys: Array<{ year: number; month: number }>;
}

export interface BigDataCepDraftState {
  rows: any[];
  deletedIds: number[];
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
 * Holds password-verified "Enable Editing" state and in-session unsaved inline drafts
 * for the Big Data section. Stays enabled indefinitely while navigating between /big-data,
 * /big-data/dashboard-2, /big-data/program-cep, and /big-data/input-data. Automatically locked
 * (and drafts cleared) ONLY when:
 *   1. User clicks "Done / Konfirmasi" (or "Batal"), OR
 *   2. User navigates outside /big-data* (handled in AppLayout), OR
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
