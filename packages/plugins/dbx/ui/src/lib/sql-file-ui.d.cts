// 给 TS 侧的类型声明（实现见 sql-file-ui.cjs，测试见 sql-file-ui.test.mjs）

import type { DangerousStatement } from "./danger-sql.cjs";

export interface PickFileRequestMessage {
  source: "plugin:viewer:dbx";
  kind: "pick-open-file";
  payload: { requestId: string; filters: { name: string; extensions: string[] }[] };
}

export type PickFileOutcome =
  | { path: string | null }
  | { timeout: true }
  | { cancelled: true };

export interface PickFileWaiter {
  requestId: string;
  promise: Promise<PickFileOutcome>;
  handle(msgOrEvent: unknown): void;
  cancel(): void;
}

export function buildPickFileRequest(opts?: { requestId?: string; plugin?: string }): PickFileRequestMessage;
export function parsePickFileResult(msgOrEvent: unknown, requestId: string): { path: string | null } | null;
export function createPickFileWaiter(opts?: { timeoutMs?: number; requestId?: string }): PickFileWaiter;
export function newRequestId(): string;
export function toDangerStatements(list: { keyword: string; text: string }[] | undefined): DangerousStatement[];

export const PICK_TIMEOUT_MS: number;
export const TIMEOUT_MESSAGE: string;
