/**
 * 结构对比的类型 —— 形状严格对齐 `.scratch/dbx-schema-diff/spec.md` 的 D2，
 * 服务端由 `lib/schema-diff.d.cts` 同一份定义。
 *
 * ⚠️ 字段名一个都别改：`lib/schema-diff.contract.test.mjs` 会拿真实端点响应
 * 逐字段校验这些名字。改了服务端不改这里，界面会静默读到 undefined。
 */

export type DiffStatus = "same" | "onlyLeft" | "onlyRight" | "changed";

export interface ColumnValue {
  type: string;
  nullable: boolean;
  pk: boolean;
  /** 无默认值 → null（与字符串 "null" 区分） */
  default: string | null;
}

export interface IndexValue {
  unique: boolean;
  columns: string[];
}

export interface FkValue {
  columns: string[];
  refTable: string;
  refColumns: string[];
  /** 仅在非空时出现（SQLite 没有 schema） */
  refSchema?: string;
}

export interface DiffItem<V> {
  name: string;
  status: DiffStatus;
  /** 仅 changed：哪些字段不同。列 type|nullable|pk|default；索引 unique|columns；外键 columns|target */
  fields?: string[];
  left?: V;
  right?: V;
}

export interface ColumnCount {
  left: number | null;
  right: number | null;
}

export interface TableDiff {
  name: string;
  status: DiffStatus;
  columnCount: ColumnCount;
  /** status === "same" 时不存在 */
  columns?: DiffItem<ColumnValue>[];
  /** 索引信息没取到时不存在（coverage.indexes === false） */
  indexes?: DiffItem<IndexValue>[];
  /** 外键信息没取到时不存在（coverage.foreignKeys === false） */
  foreignKeys?: DiffItem<FkValue>[];
}

export interface DiffCounts {
  onlyLeft: number;
  onlyRight: number;
  changed: number;
}

export interface DiffSide {
  connectionId: string;
  database: string | null;
  dialect: string;
  tables: number;
  columns: number;
}

export interface SchemaDiff {
  left: DiffSide;
  right: DiffSide;
  summary: {
    tables: { onlyLeft: number; onlyRight: number; changed: number; same: number };
    columns: DiffCounts;
    /** null = 这一类没取到（不是 0 差异） */
    indexes: DiffCounts | null;
    foreignKeys: DiffCounts | null;
  };
  tables: TableDiff[];
  /** 任一侧列信息被 9000 行上限截断 */
  truncated: boolean;
  coverage: { indexes: boolean; foreignKeys: boolean };
  /** 降级/局限的显式说明（显示成警示条） */
  notes: string[];
}
