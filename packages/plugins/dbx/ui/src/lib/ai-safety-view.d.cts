// 给 TS 侧的类型声明（实现见 ai-safety-view.cjs，测试见 ai-safety-view.test.mjs）
import type { PendingItem } from "./approval-view.cjs";

export interface RequestGuard {
  next(): number;
  isCurrent(token: number): boolean;
}

export interface PendingFetcher {
  guard: RequestGuard;
  fetchPending(
    set: (partial: { pending: PendingItem[] }) => void,
    get: (path: string) => Promise<{ ok: boolean; items?: PendingItem[] }>,
  ): Promise<void>;
}

export const PENDING_PATH: string;
export function createPendingFetcher(): PendingFetcher;
