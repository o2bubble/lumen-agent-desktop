// 给 TS 侧的类型声明（实现见 approval-view.cjs，测试见 approval-view.test.mjs）

export type ResolveAction = "allow_once" | "allow_always" | "deny";

export interface PendingItem {
  id: string;
  tool: string;
  connectionId: string;
  connectionName?: string;
  database?: string;
  /** 命令 / 语句原文 */
  detail: string;
  createdAt: string | number;
  expiresAt: string | number;
  remainingMs?: number;
}

export interface PendingGroup {
  connectionId: string;
  connectionName: string;
  items: PendingItem[];
}

export function remainingMs(item: Partial<PendingItem>, now?: number): number;
export function formatRemaining(ms: number): string;
export function groupPending(items: PendingItem[] | undefined | null): PendingGroup[];
export function actionLabel(action: string): string;
