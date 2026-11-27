// lib/er-sql.cjs 的类型声明。
//
// 列顺序是 buildGraph 的契约（改这里要同步改 02）：
//   columns: [table_name, column_name, column_type, is_nullable, column_key, pk?]
//   fks:     [table_name, column_name, ref_schema, ref_table, ref_column, constraint_name, ordinal]
//   indexes: [table_name, index_name, non_unique, column_name, seq]

export type ErDialect = "mysql" | "pg" | "sqlite";

/** 目标库/模式。SQLite 忽略此参数（其「库」是文件，按连接区分）。 */
export interface ErDb {
  database?: string | null;
  [key: string]: unknown;
}

/** 标识符转义：MySQL 反引号、PG/SQLite 双引号，内部同种引号翻倍；未知方言抛错。 */
export function exportId(dialect: string, name: string): string;

/** 列 SQL；未知方言返回 null（不抛错）。 */
export function columnsSql(dialect: string, db?: ErDb): string | null;

/** 外键 SQL；未知方言返回 null（不抛错）。 */
export function fksSql(dialect: string, db?: ErDb): string | null;

/** 索引 SQL（基数判定用唯一索引）；未知方言返回 null（不抛错）。 */
export function indexesSql(dialect: string, db?: ErDb): string | null;
