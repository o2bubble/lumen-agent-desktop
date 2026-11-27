// ── ER 方言 SQL 构造器（纯函数，零依赖）──
//
// ER 端点要「一条列 SQL + 一条外键 SQL 拿全库元数据」，不逐表 describe
// （逐表 4.4s vs 批量 285ms，差 15 倍，实测见 .scratch/dbx-er-diagram/spec.md）。
//
// ## 列顺序是 buildGraph 的契约
//
// 下游 lib/er-graph.cjs 按**下标**读行，不认列名。改这里的列顺序必须同步改 02：
//   columns: [table_name, column_name, column_type, is_nullable, column_key, pk?]
//   fks:     [table_name, column_name, ref_schema, ref_table, ref_column, constraint_name, ordinal]
//   indexes: [table_name, index_name, non_unique, column_name, seq]
// 列顺序错了不会报错，只会让外键名读成 schema —— 静默串列最难查。
//
// ## 引擎不支持参数化查询
//
// 库名只能内联进 SQL，因此本层的核心风险是标识符转义：MySQL 反引号、PG/SQLite
// 双引号，内部同种引号翻倍。库名可能带引号（`we"ird`name`）与中文（`滤波器`）。
//
// ## 不认识的方言 → 三个构造器返回 null（不抛错、不猜默认）

"use strict";

const QUOTE = { mysql: "`", pg: '"', sqlite: '"' };

const DIALECTS = {
  mysql: "mysql",
  mariadb: "mysql",
  pg: "pg",
  postgres: "pg",
  postgresql: "pg",
  sqlite: "sqlite",
  sqlite3: "sqlite",
};

/** 任意输入 → 规范方言名；不认识返回 null（绝不瞎猜）。 */
function dialectOf(dialect) {
  if (typeof dialect !== "string") return null;
  return DIALECTS[dialect.trim().toLowerCase()] || null;
}

/**
 * 标识符转义：MySQL 用反引号，PG/SQLite 用双引号，内部同种引号翻倍。
 * 只在 SQL 构造器内部调用（调用前已把未知方言挡成 null），
 * 这里对未知方言直接抛错，不返回一个没转义过的名字。
 */
function exportId(dialect, name) {
  const d = dialectOf(dialect);
  if (!d) throw new Error(`不支持的方言：${JSON.stringify(dialect)}`);
  const s = String(name == null ? "" : name);
  const q = QUOTE[d];
  return q + s.split(q).join(q + q) + q;
}

// 库名是**字符串字面量**（WHERE TABLE_SCHEMA = '...'），不是标识符：
// 按单引号翻倍（与 sql-escape 的 sqlLiteral 同规则），不套反引号/双引号。
function lit(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

// 库名缺省时的止损：空库名 → WHERE = ''，匹配不到任何真实 schema，
// 结果为空图 —— 可预期的「什么都没有」，而不是把整台实例的表都画进来。
function dbName(db) {
  return db && db.database != null ? String(db.database) : "";
}

// ── MySQL：information_schema（spec 实测 SQL）─────────────────────
function mysqlColumns(db) {
  // ⚠️ 第 6 列（pk）占位 NULL、第 7 列必须给 TABLE_SCHEMA：
  // buildGraph 拿「表的 schema」去匹配外键行的 REFERENCED_TABLE_SCHEMA
  // （spec D1c 规则 2「ref_schema 权威」）。列行不带 schema 时，每条边都被判成
  // 「目标 schema 不存在」而丢弃 —— 2026-11-27 真机验收抓到的就是这个：
  // SQLite 因为 ref_schema 恒为 '' 毫无问题，MySQL / PG 却一条边都出不来。
  // MySQL 主键靠第 5 列 COLUMN_KEY='PRI' 判定，所以第 6 列空着即可。
  return (
    "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, " +
    "NULL AS pk, TABLE_SCHEMA AS table_schema " +
    "FROM information_schema.COLUMNS " +
    `WHERE TABLE_SCHEMA = ${lit(db)} ` +
    "ORDER BY TABLE_NAME, ORDINAL_POSITION"
  );
}

function mysqlFks(db) {
  return (
    "SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, " +
    "REFERENCED_COLUMN_NAME, CONSTRAINT_NAME, ORDINAL_POSITION " +
    "FROM information_schema.KEY_COLUMN_USAGE " +
    `WHERE TABLE_SCHEMA = ${lit(db)} AND REFERENCED_TABLE_NAME IS NOT NULL ` +
    "ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION"
  );
}

// 主键索引（PRIMARY）必须保留：单列主键上的外键要判 1:1。
function mysqlIndexes(db) {
  return (
    "SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SEQ_IN_INDEX " +
    "FROM information_schema.STATISTICS " +
    `WHERE TABLE_SCHEMA = ${lit(db)} ` +
    "ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX"
  );
}

// ── SQLite：pragma 表值函数（spec 实测 SQL）──────────────────────
// 不按库名过滤：SQLite 的「库」是文件，main/temp/附属库同处一个连接，
// 按名过滤会漏表（spec 实测 SQL 同样没有库名条件）。三个函数的 db 参数不参与拼接。
//
// 列 SQL 多一个 p.pk（第 6 列）：buildGraph 把 pk>0 也当主键。
function sqliteColumns() {
  return (
    'SELECT m.name AS table_name, p.name AS column_name, p.type AS column_type, ' +
    'p."notnull" AS not_null, \'\' AS column_key, p.pk AS pk ' +
    "FROM sqlite_master m JOIN pragma_table_info(m.name) p " +
    "WHERE m.type = 'table' " +
    "ORDER BY m.name, p.cid"
  );
}

// 第 3 列 ref_schema 恒为 ''（SQLite 没有 schema：附属库名 = 数据库本身）；
// 约束名用 'fk_' || fk.id（pragma 不给约束名，但同一复合外键共享同一 id）。
function sqliteFks() {
  return (
    'SELECT m.name AS table_name, fk."from" AS column_name, \'\' AS ref_schema, ' +
    'fk."table" AS ref_table, fk."to" AS ref_column, ' +
    "'fk_' || fk.id AS constraint_name, fk.id AS ordinal " +
    "FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) fk " +
    "WHERE m.type = 'table' " +
    "ORDER BY m.name, fk.id, fk.seq"
  );
}

// non_unique = 1 - unique（1=非唯一、0=唯一），与 buildGraph 的 1/0 解读对齐。
function sqliteIndexes() {
  return (
    'SELECT m.name AS table_name, i.name AS index_name, ' +
    '1 - i."unique" AS non_unique, ii.name AS column_name, ii.seqno AS seq ' +
    "FROM sqlite_master m " +
    "JOIN pragma_index_list(m.name) i " +
    "JOIN pragma_index_info(i.name) ii " +
    "WHERE m.type = 'table' " +
    "ORDER BY m.name, i.name, ii.seqno"
  );
}

// ── PostgreSQL：标准 information_schema（**未实测**，写成标准形式）──
function pgColumns(db) {
  return (
    // 第 6/7 列同 MySQL：pk 占位 + table_schema（ref_schema 匹配要用）
    "SELECT table_name AS table_name, column_name AS column_name, " +
    "data_type AS column_type, is_nullable AS is_nullable, '' AS column_key, " +
    "NULL AS pk, table_schema " +
    "FROM information_schema.columns " +
    `WHERE table_schema = ${lit(db)} ` +
    "ORDER BY table_name, ordinal_position"
  );
}

// ref_schema 取「被引用约束」所在的 schema：constraint_column_usage 给出
// 被引用表名/列名，key_column_usage 给出源列，table_constraints 限定 FOREIGN KEY，
// 并在其中再 join 一份 key_column_usage（别名 ku2）读取被引用约束的 schema。
function pgFks(db) {
  return (
    "SELECT k.table_name AS table_name, k.column_name AS column_name, " +
    "ku2.table_schema AS ref_schema, c.table_name AS ref_table, " +
    "c.column_name AS ref_column, k.constraint_name AS constraint_name, " +
    "k.ordinal_position AS ordinal " +
    "FROM information_schema.table_constraints t " +
    "JOIN information_schema.key_column_usage k " +
    "  ON k.constraint_schema = t.constraint_schema " +
    " AND k.constraint_name = t.constraint_name " +
    "JOIN information_schema.constraint_column_usage c " +
    "  ON c.constraint_schema = t.constraint_schema " +
    " AND c.constraint_name = t.constraint_name " +
    "JOIN information_schema.key_column_usage ku2 " +
    "  ON ku2.constraint_schema = c.constraint_schema " +
    " AND ku2.constraint_name = c.constraint_name " +
    " AND ku2.column_name = c.column_name " +
    "WHERE t.constraint_type = 'FOREIGN KEY' " +
    `AND t.table_schema = ${lit(db)} ` +
    "ORDER BY k.table_name, k.constraint_name, k.ordinal_position"
  );
}

// information_schema 没有「索引列」；PG 的索引走 pg_catalog：
// pg_index.indisunique → non_unique = NOT indisunique（1=非唯一、0=唯一）。
function pgIndexes(db) {
  return (
    "SELECT t.relname AS table_name, ix.relname AS index_name, " +
    "CASE WHEN i.indisunique THEN 0 ELSE 1 END AS non_unique, " +
    "a.attname AS column_name, k.ord AS seq " +
    "FROM pg_catalog.pg_index i " +
    "JOIN pg_catalog.pg_class t ON t.oid = i.indrelid " +
    "JOIN pg_catalog.pg_class ix ON ix.oid = i.indexrelid " +
    "JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace " +
    "JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true " +
    "JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum " +
    `WHERE n.nspname = ${lit(db)} ` +
    "ORDER BY t.relname, ix.relname, k.ord"
  );
}

// ── 对外：方言 → 模板表 ────────────────────────────────────────
const TEMPLATES = {
  mysql: { columns: mysqlColumns, fks: mysqlFks, indexes: mysqlIndexes },
  pg: { columns: pgColumns, fks: pgFks, indexes: pgIndexes },
  sqlite: { columns: sqliteColumns, fks: sqliteFks, indexes: sqliteIndexes },
};

function build(kind, dialect, db) {
  const d = dialectOf(dialect);
  if (!d) return null;
  return TEMPLATES[d][kind](dbName(db));
}

function columnsSql(dialect, db) {
  return build("columns", dialect, db);
}
function fksSql(dialect, db) {
  return build("fks", dialect, db);
}
function indexesSql(dialect, db) {
  return build("indexes", dialect, db);
}

module.exports = { exportId, columnsSql, fksSql, indexesSql };
