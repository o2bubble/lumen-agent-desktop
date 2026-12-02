import { create } from "zustand";
import { get, del } from "../api/client";
import { createAsyncResource } from "../lib/async-state.cjs";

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

// 原先没有守卫：连续打开/关闭历史面板时旧响应可能晚到，把新列表盖回旧数据。
// 成功回 idle（历史面板没有「已加载」态）；失败清空列表，与改造前一致。
const resource = createAsyncResource<HistoryEntry[]>({
  status: "phase",
  value: "entries",
  doneStatus: "idle",
});

export const useHistoryStore = create<HistoryState>((set) => ({
  entries: [],
  phase: "idle",
  error: null,

  async load() {
    await resource.load(
      set,
      async () => {
        const r = await get<{ history: HistoryEntry[] }>("/api/history");
        return r.history ?? [];
      },
      { fail: { entries: [] } },
    );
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
