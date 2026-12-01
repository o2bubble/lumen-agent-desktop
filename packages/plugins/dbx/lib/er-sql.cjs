// ── ER 方言 SQL 构造器（纯函数，零依赖）──
//
// ER 端点要「一条列 SQL + 一条外键 SQL 拿全库元数据」，不逐表 describe
// （逐表 4.4s vs 批量 285ms，差 15 倍，实测见 .scratch/dbx-er-diagram/spec.md）。
//
// ## 列顺序是 buildGraph 的契约
//
// 下游 lib/er-graph.cjs 按**下标**读行，不认列名。改这里的列顺序必须同步改 02：
//   columns: [table_name, column_name, column_type, is_nullable, column_key, pk, schema, column_default]
//   fks:     [table_name, column_name, ref_schema, ref_table, ref_column, constraint_name, ordinal]
//   indexes: [table_name, index_name, non_unique, column_name, seq]
// 列顺序错了不会报错，只会让外键名读成 schema —— 静默串列最难查。
//
// 三种方言的 columns 统一 8 列（2026-11-30，schema-diff 轮）：SQLite 原本只有 6 列，
// 直接追加默认值会让第 7 位被读成 schema（外键边全丢），所以它也补一个空串占位。
//⚠️ 这条契约由 lib/er-contract.test.mjs 跨文件钉住（SQL 输出列数/列序 ↔ buildGraph）。
//
// ## 引擎不支持参数化查询
//
// 库名只能内联进 SQL，因此本层的核心风险是字符串字面量转义：按单引号翻倍
// （见 lit()）。库名可能带引号（O'Reilly）与中文（`滤波器`）。库名是**值**不是
// 标识符，所以不用反引号/双引号包裹。
//
// ## 不认识的方言 → 三个构造器返回 null（不抛错、不猜默认）

"use strict";

const { sqlLiteral } = require("./sql-escape.cjs");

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

// 列行的 `is_nullable` 必须是 YES/NO 字符串（或可被 buildGraph 的 isNullable 读懂的
// 同义值）—— 不要输出 0/1 的布尔标记：isNullable 把 "1" 当「可空」。
//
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
    "NULL AS pk, TABLE_SCHEMA AS table_schema, COLUMN_DEFAULT AS column_default " +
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
//
// ⚠️ `p."notnull"` 是 0/1 数字，而 buildGraph 的 isNullable 把 "1" 读成「可空」
// —— 直接输出会把 SQLite 的 NOT NULL 列全判反（2026-11-30 实测，ER 提示里
// 永远不出现 NOT NULL）。这里转成与 MySQL/PG 同义的 YES/NO。
//
// 额外的 rowid 别名规则（SQLite 文档）：`INTEGER PRIMARY KEY` 是 rowid 的别名，
// 实际不可空，但 `notnull` 仍报 0。只认「单列主键 + 类型恰好是 INTEGER」这一种
// —— 复合主键的首列、`TEXT PRIMARY KEY`（SQLite 允许其为 NULL）都不能算。
//
// 第 7 列给空串 schema 占位：SQLite 没有 schema，但 buildGraph 的 COLS.schema
// 是固定下标 6，不占位就会把第 8 列的默认值读成 schema。
function sqliteColumns() {
  return (
    'SELECT m.name AS table_name, p.name AS column_name, p.type AS column_type, ' +
    'CASE WHEN p."notnull" = 1 THEN \'NO\' ' +
    'WHEN p.pk = 1 AND upper(trim(p.type)) = \'INTEGER\' ' +
    'AND (SELECT COUNT(*) FROM pragma_table_info(m.name) WHERE pk > 0) = 1 THEN \'NO\' ' +
    'ELSE \'YES\' END AS is_nullable, ' +
    '\'\' AS column_key, p.pk AS pk, \'\' AS table_schema, ' +
    'p.dflt_value AS column_default ' +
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
    "NULL AS pk, table_schema, column_default AS column_default " +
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

// ── 单表过滤变体（ticket 02：/api/table-detail）────────────────────
//
// 同一个列序契约，只是在批量 SQL 的 WHERE 后追加一个「表名 = ?」条件。
// 不复用批量 SQL 做字符串替换：替换会依赖批量的 ORDER BY/结尾形状，
// 批量那边一改就静默失效。这里**照着同一份 SELECT 列表**写一遍，代价是
// 三处重复 —— 由 er-sql.test.mjs 的「列序与批量版完全一致」钉住。
//
// ⚠️ 表名是**值**：按方言用 sqlLiteral 内联（引擎不支持参数化）。
// lib/sql-escape.cjs 是零依赖叶子模块；er-sql 反向依赖它只会让本文件
// 从零依赖变成「依赖一个同样零依赖的叶子」，不形成环。
//
// 视图不该出现在结构展开里（它的「结构」是对象源码那件事），所以各变体都
// 保留 `m.type = 'table'` / information_schema 的表限定。

/** 表名 → 转义后的 SQL 字面量；方言不认识时调用方已经返回 null，这里不会走到。 */
function tableLit(dialect, table) {
  return sqlLiteral(table == null ? "" : String(table), dialectOf(dialect));
}

function mysqlColumnsForTable(db, table) {
  return (
    "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, " +
    "NULL AS pk, TABLE_SCHEMA AS table_schema, COLUMN_DEFAULT AS column_default " +
    "FROM information_schema.COLUMNS " +
    `WHERE TABLE_SCHEMA = ${lit(db)} AND TABLE_NAME = ${tableLit("mysql", table)} ` +
    "ORDER BY TABLE_NAME, ORDINAL_POSITION"
  );
}

function mysqlFksForTable(db, table) {
  return (
    "SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, " +
    "REFERENCED_COLUMN_NAME, CONSTRAINT_NAME, ORDINAL_POSITION " +
    "FROM information_schema.KEY_COLUMN_USAGE " +
    `WHERE TABLE_SCHEMA = ${lit(db)} AND REFERENCED_TABLE_NAME IS NOT NULL ` +
    `AND TABLE_NAME = ${tableLit("mysql", table)} ` +
    "ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION"
  );
}

function mysqlIndexesForTable(db, table) {
  return (
    "SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SEQ_IN_INDEX " +
    "FROM information_schema.STATISTICS " +
    `WHERE TABLE_SCHEMA = ${lit(db)} AND TABLE_NAME = ${tableLit("mysql", table)} ` +
    "ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX"
  );
}

// SQLite：表值函数是**绑定参数**，引擎不支持参数化 → 内联一个字面量。
// `pragma_table_info('users')` 与 `pragma_table_info(?)` 等价（真跑验证过）。
// 外键函数 pragma_foreign_key_list 里没有 name 列可 JOIN，所以直接用它本身；
// 第 1 列 table_name 照旧输出目标表名，保证列序与批量版一致。
function sqliteColumnsForTable(db, table) {
  const t = tableLit("sqlite", table);
  return (
    'SELECT m.name AS table_name, p.name AS column_name, p.type AS column_type, ' +
    'CASE WHEN p."notnull" = 1 THEN \'NO\' ' +
    'WHEN p.pk = 1 AND upper(trim(p.type)) = \'INTEGER\' ' +
    `AND (SELECT COUNT(*) FROM pragma_table_info(${t}) WHERE pk > 0) = 1 THEN 'NO' ` +
    'ELSE \'YES\' END AS is_nullable, ' +
    '\'\' AS column_key, p.pk AS pk, \'\' AS table_schema, ' +
    'p.dflt_value AS column_default ' +
    "FROM sqlite_master m JOIN pragma_table_info(m.name) p " +
    `WHERE m.type = 'table' AND m.name = ${t} ` +
    "ORDER BY m.name, p.cid"
  );
}

function sqliteFksForTable(db, table) {
  const t = tableLit("sqlite", table);
  return (
    `SELECT ${t} AS table_name, fk."from" AS column_name, \'\' AS ref_schema, ` +
    'fk."table" AS ref_table, fk."to" AS ref_column, ' +
    "'fk_' || fk.id AS constraint_name, fk.id AS ordinal " +
    `FROM pragma_foreign_key_list(${t}) fk ` +
    "ORDER BY fk.id, fk.seq"
  );
}

function sqliteIndexesForTable(db, table) {
  const t = tableLit("sqlite", table);
  return (
    `SELECT ${t} AS table_name, i.name AS index_name, ` +
    '1 - i."unique" AS non_unique, ii.name AS column_name, ii.seqno AS seq ' +
    `FROM pragma_index_list(${t}) i ` +
    "JOIN pragma_index_info(i.name) ii " +
    "ORDER BY i.name, ii.seqno"
  );
}

function pgColumnsForTable(db, table) {
  return (
    "SELECT table_name AS table_name, column_name AS column_name, " +
    "data_type AS column_type, is_nullable AS is_nullable, '' AS column_key, " +
    "NULL AS pk, table_schema, column_default AS column_default " +
    "FROM information_schema.columns " +
    `WHERE table_schema = ${lit(db)} AND table_name = ${tableLit("pg", table)} ` +
    "ORDER BY table_name, ordinal_position"
  );
}

function pgFksForTable(db, table) {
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
    `AND t.table_schema = ${lit(db)} AND t.table_name = ${tableLit("pg", table)} ` +
    "ORDER BY k.table_name, k.constraint_name, k.ordinal_position"
  );
}

function pgIndexesForTable(db, table) {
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
    `WHERE n.nspname = ${lit(db)} AND t.relname = ${tableLit("pg", table)} ` +
    "ORDER BY t.relname, ix.relname, k.ord"
  );
}

const TABLES = {
  mysql: { columns: mysqlColumnsForTable, fks: mysqlFksForTable, indexes: mysqlIndexesForTable },
  pg: { columns: pgColumnsForTable, fks: pgFksForTable, indexes: pgIndexesForTable },
  sqlite: { columns: sqliteColumnsForTable, fks: sqliteFksForTable, indexes: sqliteIndexesForTable },
};

function buildForTable(kind, dialect, db, table) {
  const d = dialectOf(dialect);
  if (!d) return null;
  return TABLES[d][kind](dbName(db), table);
}

/** 单表版：`table` 是**值**（方言转义后内联），不是标识符。 */
function columnsSqlForTable(dialect, db, table) {
  return buildForTable("columns", dialect, db, table);
}
function fksSqlForTable(dialect, db, table) {
  return buildForTable("fks", dialect, db, table);
}
function indexesSqlForTable(dialect, db, table) {
  return buildForTable("indexes", dialect, db, table);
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

module.exports = {
  columnsSql,
  fksSql,
  indexesSql,
  // 单表过滤变体（ticket 02）：同一列序契约，表名按方言转义成字面量内联
  columnsSqlForTable,
  fksSqlForTable,
  indexesSqlForTable,
};
