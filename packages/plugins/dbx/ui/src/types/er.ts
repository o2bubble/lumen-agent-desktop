/**
 * ER 图的类型 —— 形状严格对齐 `.scratch/dbx-er-diagram/spec.md` 的 D1。
 *
 * 06（画布）/ 07（标签）都从这里取类型，别各自再造一份。
 */

export interface ErColumn {
  name: string;
  type: string;
  nullable: boolean;
  pk: boolean;
}

export interface ErTable {
  name: string;
  schema?: string;
  columns: ErColumn[];
}

export interface ErEdgeEnd {
  table: string;
  column: string;
}

export type ErCardinality = "1:1" | "N:1";

export interface ErEdge {
  from: ErEdgeEnd;
  to: ErEdgeEnd;
  /** 约束名（SQLite 用 fk.id 代替，可能缺失）。 */
  name?: string;
  cardinality: ErCardinality;
}

export interface ErGraph {
  tables: ErTable[];
  edges: ErEdge[];
  /** 列行数撞到 9000 上限 —— 图不完整。 */
  truncated: boolean;
  /** 有边但没拿到列定义、被丢弃的表数。 */
  skippedTables: number;
  dialect: "mysql" | "pg" | "sqlite" | null;
  /** 拿不到边（方言不支持/查询失败），只有表与列。 */
  partial: boolean;
}

/** `related`：只画至少有一条边的表；`all`：全部表，孤立表排最后。 */
export type ErFilter = "related" | "all";
