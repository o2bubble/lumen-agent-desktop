import { create } from "zustand";
import { get, del } from "../api/client";

export interface HistoryEntry {
  at: string;
  sql: string;
  connectionId: string | null;
  connectionName: string | null;
  database: string | null;
  elapsedMs: number;
  rowCount: number;
  ok: boolean;
  error: { code: string | null; message: string | null } | null;
}

interface HistoryState {
  entries: HistoryEntry[];
  phase: "idle" | "loading" | "error";
  error: string | null;

  load(): Promise<void>;
  clear(): Promise<void>;
}

export const useHistoryStore = create<HistoryState>((set) => ({
  entries: [],
  phase: "idle",
  error: null,

  async load() {
    set({ phase: "loading", error: null });
    try {
      const r = await get<{ history: HistoryEntry[] }>("/api/history");
      set({ entries: r.history ?? [], phase: "idle" });
    } catch (e) {
      set({ error: (e as Error).message, phase: "error", entries: [] });
    }
  },

  async clear() {
    try {
      await del("/api/history");
      set({ entries: [], error: null });
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },
}));
