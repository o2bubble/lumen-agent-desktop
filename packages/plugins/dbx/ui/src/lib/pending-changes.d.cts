// 给 TS 侧的类型声明（实现见 pending-changes.cjs，测试见 pending-changes.test.mjs）

export type ChangeKind = "update" | "insert" | "delete";

export interface PendingChange {
  kind: ChangeKind;
  pk?: Record<string, unknown>;
  values?: Record<string, unknown>;
}

export interface ChangeSet {
  setCell(args: {
    pkCols: string[];
    row: unknown[];
    columns: { name: string }[];
    column: string;
    value: unknown;
  }): boolean;
  insert(tempId: string, values: Record<string, unknown>): void;
  remove(pk: Record<string, unknown>): void;
  revertRow(pkCols: string[], row: unknown[], columns: { name: string }[]): void;
  clear(): void;
  count(): number;
  pendingOf(
    pkCols: string[],
    row: unknown[],
    columns: { name: string }[],
  ): Record<string, unknown> | null;
  toPayload(): PendingChange[];
}

export function createChangeSet(): ChangeSet;
export function valueKey(v: unknown): string;
export function pkKeyOf(
  pkCols: string[],
  row: unknown[],
  columns: { name: string }[],
): string | null;
export function pkObjectOf(
  pkCols: string[],
  row: unknown[],
  columns: { name: string }[],
): Record<string, unknown> | null;
export const KINDS: { UPDATE: "update"; INSERT: "insert"; DELETE: "delete" };
