// ── ER 列顺序的**跨文件契约**测试 ──────────────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test lib/er-contract.test.mjs
//
// ## 为什么单独有这一份
//
// er-sql.cjs 决定「SQL 输出几列、每列是什么」，er-graph.cjs 按**固定下标**读行。
// 两边各自都有测试，但没有任何一条测试把前者的输出形状喂给后者 —— 2026-11-27
// 的两次真 bug 都是这样漏掉的：
//   · MySQL 列 SQL 少给 schema 位 → 每条边都被判「目标 schema 不存在」→ 边全丢
//   · 翻页页宽不一致 → 尾部表格丢失（契约在另一边，见 server.er.test.cjs）
//
// 这里的每一条断言都**同时**碰两边：改任何一边的列数/列序，另一方立刻变红。
//
// ## 列位契约（以 er-graph.cjs 顶部注释为准）
//
//   columns: [table_name, column_name, column_type, is_nullable, column_key, pk, schema, default]
//   fks:     [table_name, column_name, ref_schema, ref_table, ref_column, constraint_name, ordinal]
//   indexes: [table_name, index_name, non_unique, column_name, seq]
//
// 3 个构造器 × 若干 SQL 都断言「SELECT 列表长度」。长度只防「少一列」，防不住
// 「换了个位置」—— 所以再用一份**按该列序写的假行**喂 buildGraph，看它能不能
// 装配出该有的表与边；最后补几条按列位逐项核对的语义断言。

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { columnsSql, fksSql, indexesSql } = require("./er-sql.cjs");
const { buildGraph } = require("./er-graph.cjs");

/**
 * 契约：er-graph.cjs 顶部注释 + 它的 COLS / FKS / IDXS 下标表。
 *
 * columns 三种方言统一 8 列。历史上 SQLite 只有 6 列（无 schema），2026-11-30
 * 加默认值时必须给它补一个 schema 空串占位，否则第 7 位会被读成 schema。
 * MySQL/PG 的 ref_schema 权威匹配必须有真 schema，缺了就丢光边（真机 bug）。
 */
const ARITY = {
  columns: { mysql: 8, pg: 8, sqlite: 8 },
  fks: { mysql: 7, pg: 7, sqlite: 7 },
  indexes: { mysql: 5, pg: 5, sqlite: 5 },
};

/**
 * SELECT 顶层列项的个数。
 *
 * 只数**第一个 FROM 之前、括号深度 0** 的逗号 —— PG 的外键 SQL 里
 * `unnest(...) WITH ORDINALITY AS k(attnum, ord)` 带括号逗号，索引 SQL 的
 * `CASE ... END` 不含逗号，但括号里的必须排除，否则会被误数。
 * 本项目的三条 SQL 都不含字符串字面量里的逗号（库名是唯一的内联值，且
 * 常出现位置在 FROM 之后），所以不做完整的词法分析。
 */
function selectColumnCount(sql) {
  assert.equal(typeof sql, "string", "SQL 必须是非空字符串");
  return splitTopLevel(selectListOf(sql)).length;
}

/**
 * 取 SELECT 与第一个**顶层** FROM 之间的那段列清单。
 *
 * 引号内的字面量（SQLite 的 `p."notnull"`、`'' AS column_key`）和括号内的
 * 内容（PG 的 `CASE ... END`、`unnest(...)`）不算分隔符；只有括号深度 0、
 * 且前一个字符是空白的 `FROM` 才截断。
 */
function selectListOf(sql) {
  const m = /^[\s\S]*?\bSELECT\b/i.exec(sql);
  assert.ok(m, `找不到 SELECT：${sql.slice(0, 80)}`);
  const rest = sql.slice(m[0].length);
  let depth = 0;
  let inS = false;
  let inD = false;
  let inB = false;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (inS) { if (ch === "'") inS = false; continue; }
    if (inD) { if (ch === '"') inD = false; continue; }
    if (inB) { if (ch === "`") inB = false; continue; }
    if (ch === "'") inS = true;
    else if (ch === '"') inD = true;
    else if (ch === "`") inB = true;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0 && (i === 0 || /\s/.test(rest[i - 1])) && /^from\b/i.test(rest.slice(i))) {
      return rest.slice(0, i);
    }
  }
  assert.fail(`找不到顶层 FROM：${rest.slice(0, 120)}`);
}

const DIALECTS = ["mysql", "sqlite", "pg"];
const DB = { database: "shop" };
const KINDS = [
  ["columns", columnsSql],
  ["fks", fksSql],
  ["indexes", indexesSql],
];

// ── 1. SQL 输出列数 == buildGraph 期望的列数 ─────────────────────
for (const dialect of DIALECTS) {
  for (const [kind, fn] of KINDS) {
    test(`${dialect}.${kind}：SELECT 列数 = ${ARITY[kind][dialect]}（buildGraph 按这些下标读）`, () => {
      const sql = fn(dialect, DB);
      assert.ok(sql, `${dialect}.${kind} 不应为 null`);
      assert.equal(
        selectColumnCount(sql),
        ARITY[kind][dialect],
        `列数对不上 —— 改了 SQL 的列就要同步改 er-graph.cjs 的下标表：\n${sql}`,
      );
    });
  }
}

// ── 2. 列位的语义对应（抽查最容易串的位置）───────────────────────
//
// 按 er-graph.cjs 的下标表逐位核对：0=table、1=column、2=type、3=nullable、
// 4=key、5=pk、6=schema。能用**列别名**核就核别名（别名就是「值是哪个字段」），
// 没有别名的（MySQL 原样列名、SQLite 的 1 - i."unique"）落到子串上。
const COLS_OF = { mysql: columnsSql, sqlite: columnsSql, pg: columnsSql };
const itemsOf = (sql) => splitTopLevel(selectListOf(sql)).map((s) => s.trim());

test("三种方言 columns 的列位对应 buildGraph 的 COLS 下标表", () => {
  // 每方言第 0..5 列 + 第 8 列（默认值）；第 7 列（schema）单独断言
  const expect = {
    mysql: [/\bTABLE_NAME$/i, /\bCOLUMN_NAME$/i, /\bCOLUMN_TYPE$/i, /\bIS_NULLABLE$/i, /\bCOLUMN_KEY$/i, /^NULL\s+AS\s+pk$/i],
    sqlite: [
      /AS\s+table_name$/i, /AS\s+column_name$/i, /AS\s+column_type$/i, /AS\s+is_nullable$/i,
      /AS\s+column_key$/i, /\bp\.pk\s+AS\s+pk$/i,
    ],
    pg: [
      /AS\s+table_name$/i, /AS\s+column_name$/i, /AS\s+column_type$/i, /AS\s+is_nullable$/i,
      /AS\s+column_key$/i, /^NULL\s+AS\s+pk$/i,
    ],
  };
  for (const dialect of DIALECTS) {
    const items = itemsOf(COLS_OF[dialect](dialect, DB));
    assert.equal(items.length, ARITY.columns[dialect], `${dialect} columns 应 ${ARITY.columns[dialect]} 列`);
    expect[dialect].forEach((re, i) => {
      assert.match(items[i], re, `${dialect} columns 第 ${i + 1} 列（下标 ${i}）不对：${items[i]}`);
    });
    assert.match(items[7], /AS\s+column_default$/i, `${dialect} columns 第 8 列（下标 7）应是默认值`);
  }
});

test("MySQL / PG 的 columns 第 7 列（下标 6）是 schema —— 没有它 MySQL/PG 的边会全丢", () => {
  // 2026-11-27 真机 bug：这里少了 schema 列，buildGraph 判「目标 schema 不存在」丢光边。
  assert.match(itemsOf(columnsSql("mysql", DB))[6], /TABLE_SCHEMA\s+AS\s+table_schema/i);
  assert.match(itemsOf(columnsSql("pg", DB))[6], /^table_schema$/i);
});

test("SQLite 的 columns 第 7 列（下标 6）必须是 schema 空串占位 —— 不能被默认值占位", () => {
  // SQLite 没有 schema：ref_schema 恒 ''，未限定 schema 按「单处同名」匹配。
  // 但 buildGraph 的 COLS.schema 是固定下标 6 —— 直接在这里塞默认值，
  // 会把每个默认值当成 schema，外键边全丢（这正是加这一列时最容易犯的错）。
  const items = itemsOf(columnsSql("sqlite", DB));
  assert.equal(items.length, 8);
  assert.match(items[6], /^''\s+AS\s+table_schema$/i);
  assert.match(items[7], /AS\s+column_default$/i);
});

test("SQLite 的 is_nullable 是 CASE 出来的 YES/NO —— 不能直接输出 notnull 的 0/1", () => {
  // 2026-11-30 实测：p."notnull" 返回 1，而 buildGraph 的 isNullable 把 "1"
  // 当「可空」→ SQLite 的 NOT NULL 列全被判反（ER 提示里永远没有 NOT NULL）。
  const sql = columnsSql("sqlite", DB);
  assert.match(sql, /p\."notnull"\s*=\s*1\s+THEN\s+'NO'/i);
  assert.match(sql, /AS\s+is_nullable/i);
  assert.doesNotMatch(sql, /AS\s+not_null$/i);
});

test("三种方言 fks 的列位对应 buildGraph 的 FKS 下标表", () => {
  const expect = {
    mysql: [
      /\bTABLE_NAME$/i, /\bCOLUMN_NAME$/i, /\bREFERENCED_TABLE_SCHEMA$/i,
      /\bREFERENCED_TABLE_NAME$/i, /\bREFERENCED_COLUMN_NAME$/i, /\bCONSTRAINT_NAME$/i, /\bORDINAL_POSITION$/i,
    ],
    sqlite: [
      /AS\s+table_name$/i, /AS\s+column_name$/i, /AS\s+ref_schema$/i,
      /AS\s+ref_table$/i, /AS\s+ref_column$/i, /AS\s+constraint_name$/i, /AS\s+ordinal$/i,
    ],
    pg: [
      /AS\s+table_name$/i, /AS\s+column_name$/i, /AS\s+ref_schema$/i,
      /AS\s+ref_table$/i, /AS\s+ref_column$/i, /AS\s+constraint_name$/i, /AS\s+ordinal$/i,
    ],
  };
  for (const dialect of DIALECTS) {
    const items = itemsOf(fksSql(dialect, DB));
    assert.equal(items.length, ARITY.fks[dialect], `${dialect} fks 应 ${ARITY.fks[dialect]} 列`);
    expect[dialect].forEach((re, i) => {
      assert.match(items[i], re, `${dialect} fks 第 ${i + 1} 列（下标 ${i}）不对：${items[i]}`);
    });
  }
});

test("三种方言 indexes 的列位对应 buildGraph 的 IDXS 下标表", () => {
  const expect = {
    mysql: [/\bTABLE_NAME$/i, /\bINDEX_NAME$/i, /\bNON_UNIQUE$/i, /\bCOLUMN_NAME$/i, /\bSEQ_IN_INDEX$/i],
    sqlite: [/AS\s+table_name$/i, /AS\s+index_name$/i, /AS\s+non_unique$/i, /AS\s+column_name$/i, /AS\s+seq$/i],
    pg: [/AS\s+table_name$/i, /AS\s+index_name$/i, /AS\s+non_unique$/i, /AS\s+column_name$/i, /AS\s+seq$/i],
  };
  for (const dialect of DIALECTS) {
    const items = itemsOf(indexesSql(dialect, DB));
    assert.equal(items.length, ARITY.indexes[dialect], `${dialect} indexes 应 ${ARITY.indexes[dialect]} 列`);
    expect[dialect].forEach((re, i) => {
      assert.match(items[i], re, `${dialect} indexes 第 ${i + 1} 列（下标 ${i}）不对：${items[i]}`);
    });
  }
});

// ── 3. 按该列序造行喂 buildGraph：能装配出表与边 ────────────────
//
// 每方言一份假行，**按各 SQL 实际会返回的列序**写（MySQL/PG 第 7 列有权
// schema，SQLite 第 7 列缺省、ref_schema 恒 ''）。若 SQL 的列序变了而这里不
// 跟着变，断言里的表/边就会错位 —— 这正是要抓的。
const SCHEMA_OF = { mysql: "shop", pg: "shop", sqlite: "" };   // 列行第 7 列
const REF_SCHEMA_OF = { mysql: "shop", pg: "shop", sqlite: "" }; // 外键行第 3 列

/** 每方言按 SQL 列序造的一行 columns（统一 8 列）。 */
function columnRow(dialect, table, column, opts = {}) {
  const { type = "int", nullable = "NO", key = "", pk = 1, dflt = null } = opts;
  // [table, column, type, nullable, key, pk, schema, default]
  return [table, column, type, nullable, key, pk, SCHEMA_OF[dialect], dflt];
}

/** 每方言按 SQL 列序造的一行 fks。 */
function fkRow(dialect, table, column, refTable, refColumn, constraint, ordinal = 1) {
  // [table, column, ref_schema, ref_table, ref_column, constraint_name, ordinal]
  return [table, column, REF_SCHEMA_OF[dialect], refTable, refColumn, constraint, ordinal];
}

/** 每方言按 SQL 列序造的一行 indexes。 */
function indexRow(dialect, table, index, nonUnique, column, seq = 1) {
  // [table, index, non_unique, column, seq]
  void dialect;
  return [table, index, nonUnique, column, seq];
}

for (const dialect of DIALECTS) {
  test(`${dialect}：按 SQL 列序造的行，buildGraph 能装配出表、列、主键与边`, () => {
    const columnRows = [
      // users(id PK, email)
      columnRow(dialect, "users", "id", { key: dialect === "mysql" ? "PRI" : "", pk: 1 }),
      columnRow(dialect, "users", "email", { type: "text", nullable: "YES", pk: 0 }),
      // orders(id PK, user_id FK → users.id)
      columnRow(dialect, "orders", "id", { key: dialect === "mysql" ? "PRI" : "", pk: 1 }),
      columnRow(dialect, "orders", "user_id", { pk: 0 }),
    ];
    const fkRows = [fkRow(dialect, "orders", "user_id", "users", "id", "fk_orders_user")];
    // users.email 单列唯一 → 不影响本用例的边，但能让唯一索引路径被走到
    const indexRows = [indexRow(dialect, "users", "uq_users_email", 0, "email")];

    const g = buildGraph({ columnRows, fkRows, indexRows });

    assert.deepEqual(
      g.tables.map((t) => t.name),
      ["orders", "users"],
      "两张表都要有（列序错位时表名会读成别的列）",
    );
    assert.equal(g.skippedTables, 0, "没有悬空边");
    assert.equal(g.edges.length, 1, `应有 1 条边，实得 ${JSON.stringify(g.edges)}`);
    assert.deepEqual(g.edges[0].from, { table: "orders", column: "user_id" });
    // 目标表的 schema 非空时会挂到 to.schema（er-graph 的输出约定）
    assert.deepEqual(
      g.edges[0].to,
      REF_SCHEMA_OF[dialect] === "" ? { table: "users", column: "id" } : { table: "users", column: "id", schema: REF_SCHEMA_OF[dialect] },
    );
    assert.equal(g.edges[0].cardinality, "N:1", "user_id 不唯一 → N:1");
    assert.equal(g.edges[0].name, "fk_orders_user", "约束名读的是第 6 列（不是 schema）");

    const idPk = g.tables.find((t) => t.name === "users").columns.find((c) => c.name === "id");
    assert.equal(idPk.pk, true, "主键要从第 5/6 列读出来");
    const emailCol = g.tables.find((t) => t.name === "users").columns.find((c) => c.name === "email");
    assert.equal(emailCol.nullable, true, "is_nullable 读的是第 4 列");
  });

  test(`${dialect}：schema 缺失（第 7 列没给）→ 边被丢，计入 skippedTables`, () => {
    // 把「列缺 schema 位」那个真 bug 钉成回归：短行（6 列）时 MySQL/PG
    // 拿不到 schema，边全丢；SQLite 的 ref_schema 本就为 ''，不受影响。
    const columnRows = [
      ["users", "id", "int", "NO", "", 1], // 少了第 7 列 schema
      ["orders", "id", "int", "NO", "", 1],
      ["orders", "user_id", "int", "NO", "", 0],
    ];
    const fkRows = [fkRow(dialect, "orders", "user_id", "users", "id", "fk")];
    const g = buildGraph({ columnRows, fkRows, indexRows: [] });
    if (REF_SCHEMA_OF[dialect] === "") {
      // SQLite：ref_schema 为空 → 未限定 schema，单处同名即认，边保留
      assert.equal(g.edges.length, 1);
      assert.equal(g.skippedTables, 0);
    } else {
      // MySQL / PG：ref_schema 权威，表的 schema 位缺失就找不到 → 丢边
      assert.equal(g.edges.length, 0, "列行缺 schema 时 MySQL/PG 的边必须被丢（这正是真机 bug）");
      assert.ok(g.skippedTables > 0);
    }
  });
}

// ── 4. SQLite 的可空性：SQL 造出的 YES/NO 必须被 buildGraph 正确解读 ──
//
// SQL 侧改了 CASE，但如果 buildGraph 的 isNullable 又把 "NO" 读错，问题只是
// 从「SQL 错」搬到「解析错」。这一条把两端连起来。
test("SQLite：is_nullable=NO 的列经 buildGraph 后 nullable === false", () => {
  const g = buildGraph({
    columnRows: [
      columnRow("sqlite", "a", "id", { nullable: "NO", pk: 1 }),
      columnRow("sqlite", "a", "note", { nullable: "YES", pk: 0 }),
    ],
    fkRows: [],
    indexRows: [],
  });
  const t = g.tables.find((x) => x.name === "a");
  assert.equal(t.columns.find((c) => c.name === "id").nullable, false, "NOT NULL 列必须是不可空");
  assert.equal(t.columns.find((c) => c.name === "note").nullable, true);
});

// ── 工具 ──────────────────────────────────────────────────────────
function splitTopLevel(s) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}
