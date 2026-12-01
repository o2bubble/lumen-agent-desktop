// 给 TS 侧的类型声明（实现见 danger-sql.cjs，测试见 danger-sql.test.mjs）

export interface DangerousStatement {
  /** 原文语句片段（含字面量，供弹窗展示）。 */
  sql: string;
  /** 命中原因：危险关键字本身，或「DELETE/UPDATE 没有 WHERE」。 */
  reason: string;
}

/** 扫描整段 SQL，返回危险语句列表；空数组 = 无危险。 */
export function findDangerousStatements(sql: string): DangerousStatement[];

/** 把注释/字符串字面量换成空格（等长）。 */
export function maskSql(sql: string): string;

/** 在已 mask 的 SQL 上按分号切段。 */
export function splitStatements(masked: string): { start: number; end: number; text: string }[];

export const DANGER_KEYWORDS: ReadonlySet<string>;
export const DANGER_KEYWORDS_EXTRA: ReadonlySet<string>;
