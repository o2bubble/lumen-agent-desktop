// lib/page-sql.cjs 的类型声明（实现见 page-sql.cjs，测试见 page-sql.test.mjs）
//
// 分页模式下排序 / 过滤 / 分页一起下推到数据库（spec P0 / D0）。
// 条件形状与 lib/sort-filter.cjs 的 applyQueryView 保持一致，便于两种模式
// 共用前端已保存的 sort / filters。

/** 与 sort-filter 同形状：column 是列名，dir 缺省 asc。 */
export interface PageSort {
  column: string;
  dir?: "asc" | "desc";
}

/** 与 sort-filter 同形状：column 是列名，op 是 10 个操作符之一，value 内联转义。 */
export type PageFilterOp =
  | "eq"
  | "ne"
  | "contains"
  | "startsWith"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "isNull"
  | "isNotNull";

export interface PageFilter {
  column: string;
  op: PageFilterOp;
  /** isNull / isNotNull 不用；其余必填 */
  value?: unknown;
}

export interface PageSqlInput {
  /** 用户原始查询；末尾分号会被剥掉 */
  userSql: string;
  sort?: PageSort[];
  filters?: PageFilter[];
  /** 0 起；必须是非负整数 */
  page: number;
  /** 由调用方夹过上限 */
  pageSize: number;
  dialect: string;
}

export interface CountSqlInput {
  userSql: string;
  filters?: PageFilter[];
  dialect: string;
}

/**
 * 取全表某一页的 SQL。
 * 无过滤不出现 WHERE，无排序不出现 ORDER BY。
 */
export function buildPageSql(input: PageSqlInput): string;

/** 全表行数 SQL（过滤下推、不计排序与分页）。 */
export function buildCountSql(input: CountSqlInput): string;

/** 剥掉末尾一个语句分隔符 `;`（连同其后空白与注释）；字面量/内部分号不动。 */
export function stripTrailingSemicolon(sql: string): string;

/**
 * 粗筛「是否可能是查询」（select/with/show/describe/desc/explain 开头）。
 * 不做 SQL 解析；写操作/DDL 返回 false。
 */
export function isProbablySelect(sql: unknown): boolean;
