import { create } from "zustand";
import { post } from "../api/client";
import { createRequestGuard } from "../lib/connection-tree.cjs";
import type { PlanResponse } from "../types/plan";

export interface PlanLoadParams {
  connectionId: string;
  /** 没选库时不传（SQLite 不需要）。 */
  database?: string | null;
  sql: string;
}

interface PlanState {
  status: "idle" | "loading" | "done" | "error";
  error: string | null;
  plan: PlanResponse | null;

  /** 打 `POST /api/explain`。**只取计划，不执行语句**（EXPLAIN 本身只读）。 */
  load(params: PlanLoadParams): Promise<void>;
  reset(): void;
}

/**
 * 换连接/换库时上一次的请求可能晚到 —— 只接受最新序号的响应，
 * 否则旧计划的树会被「填」到新连接上（张冠李戴）。
 */
const guard = createRequestGuard();

export const usePlanStore = create<PlanState>((set) => ({
  status: "idle",
  error: null,
  plan: null,

  async load({ connectionId, database, sql }) {
    const token = guard.next();
    set({ status: "loading", error: null });
    let plan: PlanResponse;
    try {
      // 信封 `{ ok: true, plan }` 会被 client 解包成顶层字段
      const res = await post<{ plan?: PlanResponse }>("/api/explain", {
        connectionId,
        database: database || undefined,
        sql,
      });
      if (!res || !res.plan) throw new Error("执行计划端点没有返回计划");
      plan = res.plan;
    } catch (e) {
      if (!guard.isCurrent(token)) return;
      set({ status: "error", error: (e as Error)?.message || String(e), plan: null });
      return;
    }
    if (!guard.isCurrent(token)) return;
    set({ plan, status: "done", error: null });
  },

  reset() {
    guard.next();
    set({ status: "idle", error: null, plan: null });
  },
}));
