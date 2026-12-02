// 给 TS 侧的类型声明（实现见 table-detail.cjs，测试见 table-detail.test.mjs）
//
// 输入是 ER 图三条批量 SQL 的行数组（单表过滤后），行序契约见 er-sql.cjs；
// 输出是面板展开区的「列 / 索引 / 外键」视图模型。
// 行元组类型复用 er-graph 的 ColumnRow / FkRow / IndexRow。

import type { ColumnRow, FkRow, IndexRow } from "./er-graph";

export interface TableColumn {
  name: string;
  type: string;
  nullable: boolean;
  /** 复合主键的每一列都为 true */
  pk: boolean;
  default: string | number | null;
  /** 仅当该列被「单列唯一索引」覆盖时出现；复合唯一索引不置此位 */
  unique?: boolean;
}

export interface TableIndex {
  name: string;
  /** 整组是否唯一（复合唯一索引的整组为 true，单列不加 unique 标记） */
  unique: boolean;
  /** 索引包含的列，按 seq 排序 */
  columns: string[];
}

export interface TableForeignKey {
  /** 约束名（SQLite 用 fk_id 占位） */
  name: string;
  /** 源列，按 ordinal 排序；复合外键成组给出 */
  columns: string[];
  refTable: string;
  /** 目标列，按 ordinal 排序，与 columns 一一对应 */
  refColumns: string[];
  /** 单列外键才有：便于直接显示 */
  column?: string;
  refColumn?: string;
}

export interface TableDetailInput {
  columnRows?: ColumnRow[];
  indexRows?: IndexRow[];
  fkRows?: FkRow[];
  /** 要展开的表名；不属于它的行一律丢弃 */
  table: string;
}

export interface TableDetail {
  columns: TableColumn[];
  indexes: TableIndex[];
  foreignKeys: TableForeignKey[];
}

export function buildTableDetail(input: TableDetailInput): TableDetail;
