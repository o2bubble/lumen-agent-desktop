import { create } from "zustand";
import { post } from "../api/client";
import { createRequestGuard } from "../lib/connection-tree.cjs";
import {
  defaultErState,
  erStorageKey,
  readErState,
  writeErState,
  type ErPersistedState,
} from "../lib/er-persist.cjs";
import type { ErFilter, ErGraph } from "../types/er";

export type { ErFilter, ErGraph };

export interface ErLoadParams {
  /** 没有连接 → 直接落到空态（`idle`），不发请求。 */
  connectionId: string | null;
  /** 没有库 → 同上（引擎会报 No database selected，不值得跑一趟）。 */
  database: string | null;
  schema?: string;
}

interface ErState {
  status: "idle" | "loading" | "done" | "error";
  error: string | null;
  /** 元数据 —— **不持久化**（表结构会变，重开时重新拉）。 */
  graph: ErGraph | null;
  /** 用户拖过的表。没拖过的按 D3 自动布局，作为兜底。 */
  positions: Record<string, { x: number; y: number }>;
  viewport: { zoom: number; x: number; y: number };
  /** 默认 `related`：孤立表不占画面。 */
  filter: ErFilter;
  search: string;

  load(params: ErLoadParams): Promise<void>;
  setPosition(table: string, pos: { x: number; y: number }): void;
  setViewport(v: { zoom: number; x: number; y: number }): void;
  setFilter(f: ErFilter): void;
  setSearch(s: string): void;
  reset(): void;
}

// 切库时上一次的请求可能晚到 —— 只接受最新序号的响应。
const guard = createRequestGuard();

function log(msg: string): void {
  console.warn(`[er] ${msg}`);
}

function persist(key: string, state: { positions: ErState["positions"]; viewport: ErState["viewport"] }): void {
  writeErState(key, { positions: state.positions, viewport: state.viewport } satisfies ErPersistedState);
}

/** 面板可能同时开着多个库的 ER 标签：持久化跟着「当前库」走，换库时重新读。 */
let currentKey: string | null = null;

export const useErStore = create<ErState>((set, get) => ({
  status: "idle",
  error: null,
  graph: null,
  positions: {},
  viewport: { ...defaultErState().viewport },
  filter: "related",
  search: "",

  async load({ connectionId, database, schema }) {
    if (!connectionId || !database) {
      // 推进守卫：让在途请求的响应作废，别让它稍后把图填回来
      guard.next();
      currentKey = null;
      set({
        status: "idle",
        error: null,
        graph: null,
        positions: {},
        viewport: { ...defaultErState().viewport },
        search: "",
      });
      return;
    }
    const key = erStorageKey({ connectionId, database, schema });
    const token = guard.next();

    // 换库才重装位置：同一个库刷新元数据（用户点了刷新）不该把拖好的位置冲掉
    if (key !== currentKey) {
      const saved = readErState(key);
      set({ positions: saved.positions, viewport: saved.viewport });
      currentKey = key;
    }
    // search 是临时的，重载即清空；filter 是用户偏好，保留
    set({ status: "loading", error: null, graph: null, search: "" });

    let graph: ErGraph;
    try {
      const res = await post<{ ok?: boolean; graph?: ErGraph }>("/api/er-graph", {
        connectionId,
        database: database || undefined,
        schema: schema || undefined,
      });
      if (!res || !res.graph) throw new Error("ER 端点没有返回图");
      graph = res.graph;
    } catch (e) {
      if (!guard.isCurrent(token)) return;
      set({ status: "error", error: (e as Error)?.message || String(e), graph: null });
      return;
    }
    if (!guard.isCurrent(token)) return;

    if (graph.partial) log(`方言 ${graph.dialect ?? "未知"} 拿不到关系，只显示表与列`);
    if (graph.truncated) log("列信息被截断，图不完整");
    if (graph.skippedTables > 0) log(`${graph.skippedTables} 张表有边但缺列定义，已跳过`);

    set({ graph, status: "done", error: null });
  },

  setPosition(table, pos) {
    const positions = { ...get().positions, [table]: { x: pos.x, y: pos.y } };
    set({ positions });
    if (currentKey) persist(currentKey, { positions, viewport: get().viewport });
  },

  setViewport(v) {
    set({ viewport: { zoom: v.zoom, x: v.x, y: v.y } });
    if (currentKey) persist(currentKey, { positions: get().positions, viewport: get().viewport });
  },

  setFilter(f) {
    set({ filter: f });
  },

  setSearch(s) {
    set({ search: s });
  },

  reset() {
    guard.next();
    currentKey = null;
    set({
      status: "idle",
      error: null,
      graph: null,
      positions: {},
      viewport: { ...defaultErState().viewport },
      search: "",
      // filter 是用户偏好，reset 也保留
    });
  },
}));
