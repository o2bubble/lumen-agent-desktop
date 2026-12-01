import { create } from "zustand";
import { get, post, put } from "../api/client";
import type { PendingItem, ResolveAction } from "../lib/approval-view.cjs";

/**
 * spec `.scratch/dbx-ai-safety/spec.md`「HTTP 契约（面板侧）」。
 * 端点形状照规格，面板**不新增/改名**端点。
 */
export type Tier = "read" | "write" | "danger";
export type PolicyAction = "allow" | "ask" | "deny";
export type TierPolicy = Record<Tier, PolicyAction>;

export interface ConnectionPolicy {
  id: string;
  name: string;
  type: string;
  policy: TierPolicy;
}

export interface SafetySettings {
  default: TierPolicy;
  connections: ConnectionPolicy[];
}

export type { PendingItem, ResolveAction };

/** 轮询间隔（票据 04：每 2s 拉一次待批列表）。 */
export const POLL_INTERVAL_MS = 2000;

/**
 * PUT 的形状（规格：`{ version:1, default, connections:{ <id>: 覆盖字段 } }`）。
 *
 * GET 返回的连接 `policy` 是**合并后**的有效值，PUT 却要的是覆盖字段。
 * 这里统一按全量覆盖写：把每条的三个档都写进去，语义与用户看到的表格一致
 * （面板上显示什么，保存后生效的就是什么）。
 */
export function toPutBody(settings: SafetySettings): {
  version: 1;
  default: TierPolicy;
  connections: Record<string, TierPolicy>;
} {
  const connections: Record<string, TierPolicy> = {};
  for (const c of settings.connections) {
    connections[c.id] = { read: c.policy.read, write: c.policy.write, danger: c.policy.danger };
  }
  return { version: 1, default: { ...settings.default }, connections };
}

interface AiSafetyState {
  /** 待批列表。轮询结果，按 `expiresAt` 原样保存（倒计时在渲染时算）。 */
  pending: PendingItem[];
  settings: SafetySettings | null;
  settingsPhase: "idle" | "loading" | "done" | "error";
  /** 设置页读取/保存失败的原因 —— 必须显示，不能像轮询那样静默。 */
  settingsError: string | null;
  saving: boolean;
  /** 一次性提示（保存成功/失败回滚），`seq` 保证同一句能重复触发。 */
  notice: { text: string; seq: number } | null;

  loadPending(): Promise<void>;
  loadSettings(): Promise<void>;
  resolve(id: string, action: ResolveAction): Promise<void>;
  /** 改某一档（默认行传 connectionId=null）。改动即 PUT；失败回滚并提示。 */
  savePolicy(connectionId: string | null, tier: Tier, action: PolicyAction): Promise<void>;
  dismissNotice(): void;
}

let noticeSeq = 0;
let inFlight = 0;

export const useAiSafetyStore = create<AiSafetyState>((set, getState) => {
  const setNotice = (text: string) => set({ notice: { text, seq: ++noticeSeq } });

  return {
    pending: [],
    settings: null,
    settingsPhase: "idle",
    settingsError: null,
    saving: false,
    notice: null,

    async loadPending() {
      // 启动/切换时的竞态：只认最后一次发出的请求。
      const seq = ++inFlight;
      try {
        const res = await get<{ ok: boolean; items?: PendingItem[] }>("/api/ai-approvals");
        if (seq !== inFlight) return;
        set({ pending: Array.isArray(res?.items) ? res.items : [] });
      } catch {
        // 轮询失败**静默**重试（票据 04）：后台抖动不该在面板上刷错误。
        // 保留上一次的列表，不让红点数闪烁归零。
      }
    },

    async loadSettings() {
      set({ settingsPhase: "loading", settingsError: null });
      try {
        const res = await get<{ ok: boolean } & SafetySettings>("/api/ai-safety");
        set({
          settings: {
            default: res.default,
            connections: Array.isArray(res.connections) ? res.connections : [],
          },
          settingsPhase: "done",
        });
      } catch (e) {
        set({ settingsPhase: "error", settingsError: (e as Error).message });
      }
    },

    async resolve(id, action) {
      await post(`/api/ai-approvals/${encodeURIComponent(id)}`, { action });
      // 立刻从列表移除（不等下一轮轮询），让按钮状态与列表一致
      set({ pending: getState().pending.filter((p) => p.id !== id) });
      // allow_always 会顺带改策略 → 设置页若已加载，过期了就得重拉
      if (action === "allow_always" && getState().settings) void getState().loadSettings();
    },

    async savePolicy(connectionId, tier, action) {
      const prev = getState().settings;
      if (!prev || getState().saving) return;
      // 乐观更新：用户改了就立刻看到新值
      const next: SafetySettings = connectionId
        ? {
            default: prev.default,
            connections: prev.connections.map((c) =>
              c.id === connectionId ? { ...c, policy: { ...c.policy, [tier]: action } } : c,
            ),
          }
        : { default: { ...prev.default, [tier]: action }, connections: prev.connections };
      set({ settings: next, saving: true, notice: null });
      try {
        const saved = await put<{ ok: boolean } & SafetySettings>("/api/ai-safety", toPutBody(next));
        set({
          settings: {
            default: saved.default ?? next.default,
            connections: Array.isArray(saved.connections) ? saved.connections : next.connections,
          },
          saving: false,
        });
      } catch (e) {
        // 回滚到改之前的值，并说清为什么
        set({ settings: prev, saving: false });
        setNotice(`保存失败，已回滚：${(e as Error).message}`);
      }
    },

    dismissNotice() {
      set({ notice: null });
    },
  };
});

/**
 * 轮询循环。由 App 在挂载时调用；返回的清理函数与 effect 的 cleanup 同形。
 * 不放进 store 里做全局单例：面板可能被宿主卸载/重载，生命周期跟着组件走。
 */
export function startApprovalPolling(intervalMs = POLL_INTERVAL_MS): () => void {
  const { loadPending } = useAiSafetyStore.getState();
  void loadPending();
  const timer = setInterval(() => {
    void useAiSafetyStore.getState().loadPending();
  }, intervalMs);
  return () => clearInterval(timer);
}
