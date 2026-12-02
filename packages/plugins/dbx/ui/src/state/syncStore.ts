import { create } from "zustand";
import { post } from "../api/client";
import { createRequestGuard } from "../lib/connection-tree.cjs";
import type { SyncParams, SyncPlan, SyncResult } from "../types/sync";

/**
 * 结构同步的状态（预览 + 执行）。
 *
 * 一次同步是「选中方向 → 拉预览 → 确认 → 执行 → 重跑对比」的短流程，
 * 它的生命周期跟着对话框走（关掉就 reset），所以放独立 store 而不是塞进 diffStore。
 *
 * 关键约束：
 *   · 预览与执行都**只发参数**（两端 + 方向），**绝不回传 SQL** ——
 *     执行端会重新生成一遍 plan（server.cjs），中间被改过就危险。
 *   · 执行必须带 `confirmed: true`（后端硬校验，缺了直接报错）。
 */

export interface SyncParamsInput {
  left: SyncParams["left"];
  right: SyncParams["right"];
  direction: SyncParams["direction"];
}

interface SyncState {
  /** 预览状态 */
  previewStatus: "idle" | "loading" | "done" | "error";
  previewError: string | null;
  plan: SyncPlan | null;

  /** 执行状态 */
  execStatus: "idle" | "running" | "done" | "error";
  result: SyncResult | null;
  execError: string | null;

  /** 拉预览（同一参数重复调用以最新一次为准）。 */
  loadPreview(params: SyncParamsInput): Promise<void>;
  /** 执行。未勾确认由 UI 闸门拦住；这里仍要求 confirmed=true。 */
  execute(params: SyncParamsInput): Promise<void>;
  reset(): void;
}

const guard = createRequestGuard();

function toPayload(p: SyncParamsInput): SyncParams {
  return {
    direction: p.direction,
    left: { connectionId: p.left.connectionId, database: p.left.database },
    right: { connectionId: p.right.connectionId, database: p.right.database },
  };
}

function msg(e: unknown): string {
  return (e as Error)?.message || String(e);
}

export const useSyncStore = create<SyncState>((set) => ({
  previewStatus: "idle",
  previewError: null,
  plan: null,

  execStatus: "idle",
  result: null,
  execError: null,

  async loadPreview(params) {
    const token = guard.next();
    set({ previewStatus: "loading", previewError: null, plan: null });
    try {
      // 端点的成功形状是「字段放顶层」：{ ok:true, plan } → 解包后就是整个 body
      const res = await post<{ plan?: SyncPlan }>("/api/schema-sync/preview", toPayload(params));
      if (!guard.isCurrent(token)) return;
      const plan = res?.plan;
      if (!plan || !Array.isArray(plan.statements)) {
        throw new Error("预览端点没有返回同步计划");
      }
      set({ previewStatus: "done", previewError: null, plan });
    } catch (e) {
      if (!guard.isCurrent(token)) return;
      set({ previewStatus: "error", previewError: msg(e), plan: null });
    }
  },

  async execute(params) {
    const token = guard.next();
    set({ execStatus: "running", result: null, execError: null });
    try {
      // 服务端回的是 `{ ok, result: SyncResult }`，client.ts 见到顶层 result 就把它
      // **解包**返回 —— 这里拿到的已经是 SyncResult 本身。早先写成 `res.result`
      // 等于在解包后的对象上再找一次 result：恒为 undefined，执行永远报
      // 「没有返回结果」（与 object-source 那次是同一类解包错位）。
      const result = await post<SyncResult>("/api/schema-sync/execute", {
        ...toPayload(params),
        // 后端硬校验：没有 true 直接报错。真正确认由 UI 的勾选框负责。
        confirmed: true,
      });
      if (!guard.isCurrent(token)) return;
      if (!result || !Array.isArray(result.executed)) {
        throw new Error("执行端点没有返回结果");
      }
      set({ execStatus: "done", result, execError: null });
    } catch (e) {
      if (!guard.isCurrent(token)) return;
      set({ execStatus: "error", execError: msg(e), result: null });
    }
  },

  reset() {
    guard.next();
    set({
      previewStatus: "idle",
      previewError: null,
      plan: null,
      execStatus: "idle",
      result: null,
      execError: null,
    });
  },
}));
