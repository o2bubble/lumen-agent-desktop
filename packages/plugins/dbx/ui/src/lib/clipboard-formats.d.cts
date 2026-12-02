// 给 TS 侧的类型声明（实现见 clipboard-formats.cjs）

export interface Col {
  name: string;
}

export type Dialect = "mysql" | "pg" | "sqlite";

export function csvField(v: unknown): string;
export function toCsv(columns: Col[], rows: unknown[][]): string;
export function toPlainValue(v: unknown): string;
export function toJson(columns: Col[], rows: unknown[][]): string;
export function toMarkdown(columns: Col[], rows: unknown[][]): string;
export function toSqlInsert(args: {
  table: string;
  dialect: Dialect;
  columns: Col[];
  rows: unknown[][];
}): string;
export function toSqlUpdate(args: {
  table: string;
  dialect: Dialect;
  pkCols: string[];
  columns: Col[];
  rows: unknown[][];
}): string;
export function toSqlWhere(args: {
  dialect: Dialect;
  pkCols: string[];
  columns: Col[];
  rows: unknown[][];
}): string;
export function toSqlIn(args: {
  dialect: Dialect;
  pkCols: string[];
  columns: Col[];
  rows: unknown[][];
}): string;
export function dialectOf(dbType: string | null | undefined): Dialect | null;
