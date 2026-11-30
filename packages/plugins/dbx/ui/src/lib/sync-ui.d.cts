// 给 TS 侧的类型声明（实现见 sync-ui.cjs，测试见 sync-ui.test.mjs）

import type { SyncPlan, SyncStatement, SyncSkipped } from "../types/sync";

export function partitionStatements(statements: SyncStatement[] | undefined): {
  safe: SyncStatement[];
  risky: SyncStatement[];
};

export function partitionSkipped(skipped: SyncSkipped[] | undefined): {
  typeChanges: SyncSkipped[];
  targetOnly: SyncSkipped[];
  other: SyncSkipped[];
};

export interface PreviewSummary {
  total: number;
  safeCount: number;
  riskyCount: number;
  skippedCount: number;
  hasExecutable: boolean;
}

export function summarizePreview(plan: Pick<SyncPlan, "statements" | "skipped"> | null | undefined): PreviewSummary;

export function canExecute(opts: {
  hasExecutable: boolean;
  acknowledged: boolean;
  busy?: boolean;
}): boolean;

export function executeFailureText(result: {
  stoppedAt?: number;
  executed?: Array<{ index: number; ok: boolean; kind: string; table: string; error?: string }>;
  total?: number;
}): string;

export function executeSuccessText(result: {
  allOk?: boolean;
  total?: number;
  stoppedAt?: number;
  executed?: Array<{ index: number; ok: boolean; kind: string; table: string; error?: string }>;
}): string;

export const DANGEROUS_CHANGE_KINDS: readonly string[];
export const UNRECOVERABLE_NOTICE: string;
