// 给 TS 侧的类型声明（实现见 plan-sqlite.cjs，测试见 plan-sqlite.test.mjs）
//
// PlanNode 是 spec D1 的统一中间表示；MySQL 解析器（ticket 03）会在自己的
// .d.cts 里各声明一份同形状的类型（有意的重复，避免并行开发文件争用），
// 集成时以 spec D1 为准。

/** EXPLAIN QUERY PLAN 行: [id, parent, notused, detail] */
export type SqlitePlanRow = [
  number | string,
  number | string,
  number | string | null,
  string,
];

export type PlanWarning = "full-scan" | "filesort" | "temp-table";

export interface PlanNode {
  /** 稳定 id（前端折叠/展开用）；虚拟根为 'root' */
  id: string;
  /** 主标签 */
  label: string;
  /** 次要说明 */
  detail?: string;
  /** 预估行数（SQLite 不填） */
  rows?: number;
  /** MySQL 用；SQLite 不填 */
  accessType?: string;
  warnings: PlanWarning[];
  children: PlanNode[];
}

/**
 * EXPLAIN QUERY PLAN 行数组 → PlanNode 树。
 * 空输入返回 null；单个根直接返回该节点；多个根由虚拟根 'root' 包住。
 */
export function buildSqlitePlan(rows: SqlitePlanRow[]): PlanNode | null;

/**
 * 行数组的列位：[ID, PARENT, DETAIL] 三个下标（第 2 列 notused 解析器不读）。
 * server.cjs 按这些下标取行，别手写魔数。
 */
export const PLAN_COLS: Readonly<{ ID: 0; PARENT: 1; DETAIL: 3 }>;
