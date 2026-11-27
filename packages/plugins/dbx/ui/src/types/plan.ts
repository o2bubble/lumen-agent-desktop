/**
 * 执行计划的类型 —— 形状严格对齐 `.scratch/dbx-explain-plan/spec.md` 的 D1。
 *
 * 两种方言（MySQL / SQLite）各自解析成这**一种**树（解析在服务端），
 * 前端只认这里的形状，不感知底层差异（规格 D1「统一中间表示」）。
 */

/** 三个高亮信号，只做这三个（规格 D2）。 */
export type PlanWarning = "full-scan" | "filesort" | "temp-table";

export interface PlanNode {
  /** 稳定 id（折叠/展开用）。 */
  id: string;
  /** 主标签：表名，或 SQLite 的一句话。 */
  label: string;
  /** 次要说明（索引名、join 类型等）。 */
  detail?: string;
  /** 预估扫描行数（MySQL 有，SQLite 无）。 */
  rows?: number;
  /** MySQL access_type：ALL / index / range / eq_ref / ref / const。 */
  accessType?: string;
  warnings: PlanWarning[];
  children: PlanNode[];
}

export interface PlanResponse {
  /** 方言；`null` = 不支持执行计划（规格 D6）。 */
  dialect: "mysql" | "sqlite" | null;
  /** 计划树；`null` 时看 `note`（优化器旁路，如 "no matching row in const table"）。 */
  root: PlanNode | null;
  /** 优化器给的一句话（MySQL 的 message 形态 / 解析失败说明）。 */
  note?: string;
  /** 原始输出：MySQL 格式化 JSON、SQLite 的 4 列表格。 */
  raw: string;
}
