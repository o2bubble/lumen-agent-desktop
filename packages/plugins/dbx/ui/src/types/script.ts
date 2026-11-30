/**
 * 多语句脚本结果的类型 —— 形状严格对齐 `.scratch/dbx-tier3/spec.md` 的 P2，
 * 服务端由 `server.cjs` 的 `toStatementResult` / `dbx_query_panel` 产出（票 05）。
 *
 * ⚠️ 字段名一个都别改：服务端改了这里不改，界面会静默读到 undefined。
 * 判失败只认 `kind === "error"`（服务端已把 `execution_error === true` 映射成它）；
 * **不要**看 `error` 字段有没有值之外的东西，也**不要**想从 `error_message` 反推 ——
 * 那是服务端的活，成功语句的 `error_message` 也有值（spec D1c）。
 */

export interface StatementColumn {
  name: string;
  type: string | null;
}

/** 一条语句自己的错误。`code` 引擎一般不给，留空即可。 */
export interface StatementError {
  message: string;
  code?: string;
}

/** 脚本里的一条语句结果。形状与单条查询的结果对齐，按 kind 分派渲染。 */
export interface StatementResult {
  /** 0 起；服务端已把引擎的 null 归一成 0 */
  index: number;
  kind: "table" | "message" | "error";
  /** kind === "table" 时存在 */
  columns?: StatementColumn[];
  rows?: unknown[][];
  /** kind === "message"：无结果集的 DDL / 写入语句影响的行数 */
  affectedRows?: number | null;
  elapsedMs?: number;
  truncated?: boolean;
  /** kind === "error" 时存在 */
  error?: StatementError;
}

/** `/api/query` 多语句（或走 batch）时返回的整体结果。 */
export interface ScriptResult {
  kind: "script";
  statements: StatementResult[];
  /** 停止在第几条（0 起）。undefined = 全部执行完 */
  stoppedAtIndex?: number;
  /** 各语句 execution_time_ms 之和 */
  elapsedMs: number;
  /** 脚本内每条查询最多多少行（引擎硬限制）—— 界面必须说明 */
  rowCapPerStatement: number;
}

/**
 * 选择器上每一格的状态：成功 / 出错。
 *
 * **没有 `skipped`**：引擎不告诉我们「总共几条」，停下位置之后根本没有结果条目 ——
 * 未执行的那些不在 `statements` 里，也就没有它们的格子可标。为此保留一个
 * 永不产生的状态只会让读代码的人以为它会用到。
 */
export type StatementStatus = "ok" | "error";
