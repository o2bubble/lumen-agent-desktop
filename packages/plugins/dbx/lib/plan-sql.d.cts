// lib/plan-sql.cjs 的类型声明。
//
// 校验结果用判别联合：ok=true 带规范化后的 sql，ok=false 带原因。
// 调用方（server 端点）应先看 ok 再拼 EXPLAIN 前缀 —— 拼之前必须放行。

/** 放行：sql 是去掉首尾空白与末尾单个分号后的语句。 */
export interface ExplainTargetOk {
  ok: true;
  sql: string;
}

/** 拒绝：reason 是人话，说明了哪一条规则没过。 */
export interface ExplainTargetRejected {
  ok: false;
  reason: string;
}

export type ExplainTargetResult = ExplainTargetOk | ExplainTargetRejected;

/** 校验一条 SQL 能否安全地拼在 EXPLAIN 前缀后面（单语句 + 首关键字白名单）。 */
export function validateExplainTarget(sql: unknown): ExplainTargetResult;

/**
 * 该方言发什么 EXPLAIN 语句；不认识的方言（含 pg/postgres/null）返回 null。
 * sql 应为此前通过 validateExplainTarget 的规范化语句。
 */
export function planStatement(dialect: string | null | undefined, sql: string): string | null;
