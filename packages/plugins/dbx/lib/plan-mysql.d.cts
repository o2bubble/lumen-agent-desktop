// 给 TS 侧的类型声明（实现见 plan-mysql.cjs，测试见 plan-mysql.test.mjs）

/** D2 三个高亮信号 */
export type PlanWarning = "full-scan" | "filesort" | "temp-table";

/** D1 统一中间表示（与 ticket 02 的 SQLite 解析同形） */
export interface PlanNode {
  /** 稳定 id（前端折叠/展开用；同一棵树内唯一） */
  id: string;
  /** 主标签：表名 / 容器名 */
  label: string;
  /** 次要说明（access_type、索引名、filtered 等） */
  detail?: string;
  /** 预估扫描行数 */
  rows?: number;
  /** MySQL access_type：ALL / index / range / eq_ref / ref / const */
  accessType?: string;
  warnings: PlanWarning[];
  children: PlanNode[];
}

export interface MysqlPlan {
  root: PlanNode | null;
  /** 优化器旁路时的原话（message 形态），或「未识别的节点: a, b」 */
  note?: string;
}

/**
 * `EXPLAIN FORMAT=JSON <sql>` 的原始字符串或已解析对象 → PlanNode 树。
 * 永不抛错：无法解析时返回 { root: null, note }。
 */
export function buildMysqlPlan(json: unknown): MysqlPlan;
