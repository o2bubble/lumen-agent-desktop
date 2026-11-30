// 给 TS 侧的类型声明（实现见 script-result.cjs，测试见 script-result.test.mjs）

import type { StatementResult } from "../types/script";

export function defaultStatementIndex(
  statements: Pick<StatementResult, "index" | "kind">[],
  stoppedAtIndex?: number,
): number;

export function stoppedHint(stoppedAtIndex?: number | null): string | null;

export function capNotice(
  statement: Pick<StatementResult, "kind" | "rows"> | null | undefined,
  cap: number,
): string | null;
