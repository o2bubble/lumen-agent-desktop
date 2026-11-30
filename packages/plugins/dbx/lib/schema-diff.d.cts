// 给 TS 侧的类型声明（实现见 schema-diff.cjs，测试见 schema-diff.test.mjs）
//
// 形状是 spec D2 的权威定义；前端 ui/src/types/diff.ts 与
// lib/schema-diff.contract.test.mjs 都按它校验。

import type { ColumnRow, FkRow, IndexRow } from "./er-graph.cjs";

export type DiffStatus = "same" | "onlyLeft" | "onlyRight" | "changed";

export interface ColumnValue {
  type: string;
  nullable: boolean;
  pk: boolean;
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

export interface TableDiff {
  name: string;
  status: DiffStatus;
  columnCount: { left: number | null; right: number | null };
  /** status === "same" 时不存在 */
  columns?: DiffItem<ColumnValue>[];
  indexes?: DiffItem<IndexValue>[];
  foreignKeys?: DiffItem<FkValue>[];
}

export interface DiffCounts {
  onlyLeft: number;
  onlyRight: number;
  changed: number;
}

export interface DiffSummary {
  tables: { onlyLeft: number; onlyRight: number; changed: number; same: number };
  columns: DiffCounts;
  /** null = 这一类没取到（查询失败），**不是** 0 差异 */
  indexes: DiffCounts | null;
  foreignKeys: DiffCounts | null;
}

export interface Side {
  tables: Map<
    string,
    {
      name: string;
      columns: Map<string, ColumnValue & { name: string }>;
      indexes: Map<string, IndexValue & { name: string }>;
      fks: Map<string, FkValue & { name: string }>;
    }
  >;
}

export interface BuildSideInput {
  columnRows?: ColumnRow[];
  fkRows?: FkRow[];
  indexRows?: IndexRow[];
  /** 本侧的库名：外键「引用本库」会被归一成空串（两侧库名不同也能判相等） */
  database?: string | null;
}

export function buildSide(input?: BuildSideInput): Side;

export function diffSides(
  left: Side,
  right: Side,
  opts?: { indexes?: boolean; foreignKeys?: boolean },
): { summary: DiffSummary; tables: TableDiff[] };

export interface PairSide {
  connectionId: string;
  database?: string | null;
  dialect: string;
}

/** 两侧能不能比：方言必须相同、不能是同一个 (连接, 库)。 */
export function checkPair(left: PairSide, right: PairSide): { ok: true } | { ok: false; error: string };
