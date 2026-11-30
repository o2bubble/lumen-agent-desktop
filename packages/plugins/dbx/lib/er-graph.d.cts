// 给 TS 侧的类型声明（实现见 er-graph.cjs，测试见 er-graph.test.mjs）
//
// 行数组的列顺序契约见 er-sql.cjs（ticket 01）。这里用元组类型只约束前几列，
// 尾部的可选位（columns 的 pk 序号 / schema）用可选元素标出。

/** 列行: [table_name, column_name, column_type, is_nullable, column_key, pk, schema, default]
 *  尾部三位历史上是可选追加位（老形状短行仍可读）。 */
export type ColumnRow = [
  string,
  string,
  string | null,
  string | boolean | null,
  string | null,
  number | string | null | undefined,
  string | null | undefined,
  string | number | null | undefined,
];

/** 外键行: [table_name, column_name, ref_schema, ref_table, ref_column, constraint_name, ordinal] */
export type FkRow = [
  string,
  string,
  string | null,
  string,
  string,
  string | null,
  number | string,
];

/** 索引行: [table_name, index_name, non_unique, column_name, seq] */
export type IndexRow = [string, string, number | string | boolean, string, number | string];

export interface GraphColumn {
  name: string;
  type: string;
  nullable: boolean;
  pk: boolean;
}

export interface GraphTable {
  name: string;
  schema?: string;
  columns: GraphColumn[];
}

export interface GraphEdgeEnd {
  table: string;
  schema?: string;
  column: string;
}

export interface GraphEdge {
  from: GraphEdgeEnd;
  to: GraphEdgeEnd;
  /** 约束名（SQLite 用 fk_id 占位）；没有则省略 */
  name?: string;
  cardinality: "1:1" | "N:1";
}

export interface Graph {
  tables: GraphTable[];
  edges: GraphEdge[];
  /** 因目标表缺列定义等原因被丢弃的边所涉及的表数（去重） */
  skippedTables: number;
}

export interface BuildGraphInput {
  columnRows?: ColumnRow[];
  fkRows?: FkRow[];
  indexRows?: IndexRow[];
}

export function buildGraph(input?: BuildGraphInput): Graph;

/** 可空性解析（YES/NO 大小写、布尔、0/1 字符串）。schema-diff 复用同一判据。 */
export function isNullable(row: ArrayLike<unknown>): boolean;

/** non_unique 解析（数字 / 布尔 / "1"|"true"）。 */
export function isNonUnique(v: unknown): boolean;
