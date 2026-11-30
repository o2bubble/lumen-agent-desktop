// ── 大表分页：包装 SQL / 过滤下推 / LIKE 转义（纯逻辑，零依赖）──
//
// 运行: cd packages/plugins/dbx && node --test lib/page-sql.test.mjs
//
// ## 为什么这层单独钉死
//
// 分页模式下三条 SQL 都直接发给引擎执行，且**没有参数化**（引擎没有 params）。
//   · LIKE 元字符不转义 → 搜「50%」匹配所有行，结果被**静默放大**；
//   · 过滤/排序拼错列名 → 引擎报错还好，拼对了却语义错才难查；
//   · 分页 OFFSET 不对 → 翻页重复/漏行，用户看不出。
// 所有期望值按 ticket 表格 + spec P0/D0 手写，不调用被测函数重算。

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  buildPageSql,
  buildCountSql,
  stripTrailingSemicolon,
  isProbablySelect,
} = require("./page-sql.cjs");

const USER = "SELECT id, name FROM users";

// ── 包装形状：三种方言 ────────────────────────────────────────
test("包装形状：mysql 无过滤无排序 —— 不出现 WHERE / ORDER BY，LIMIT/OFFSET 正确", () => {
  const sql = buildPageSql({
    userSql: USER,
    sort: [],
    filters: [],
    page: 2,
    pageSize: 100,
    dialect: "mysql",
  });
  assert.strictEqual(
    sql,
    "SELECT * FROM (SELECT id, name FROM users) AS dbx_page LIMIT 100 OFFSET 200",
  );
  assert.ok(!/\bWHERE\b/.test(sql), "无过滤不应出现 WHERE");
  assert.ok(!/\bORDER BY\b/.test(sql), "无排序不应出现 ORDER BY");
});

test("包装形状：pg 标识符用双引号，过滤与排序都下推", () => {
  const sql = buildPageSql({
    userSql: USER,
    sort: [{ column: "name", dir: "desc" }],
    filters: [{ column: "id", op: "gt", value: 10 }],
    page: 1,
    pageSize: 50,
    dialect: "pg",
  });
  assert.strictEqual(
    sql,
    'SELECT * FROM (SELECT id, name FROM users) AS dbx_page WHERE "id" > 10 ORDER BY "name" DESC LIMIT 50 OFFSET 50',
  );
});

test("包装形状：sqlite 的 LIKE 带 ESCAPE '\\'（SQLite 没有默认转义符）", () => {
  const sql = buildPageSql({
    userSql: USER,
    sort: [],
    filters: [{ column: "name", op: "contains", value: "bob" }],
    page: 0,
    pageSize: 20,
    dialect: "sqlite",
  });
  assert.strictEqual(
    sql,
    "SELECT * FROM (SELECT id, name FROM users) AS dbx_page WHERE \"name\" LIKE '%bob%' ESCAPE '\\' LIMIT 20 OFFSET 0",
  );
});

test("包装形状：mysql / pg 的 LIKE 不带 ESCAPE（默认转义符就是反斜杠）", () => {
  for (const dialect of ["mysql", "pg"]) {
    const sql = buildPageSql({
      userSql: USER,
      sort: [],
      filters: [{ column: "name", op: "contains", value: "bob" }],
      page: 0,
      pageSize: 20,
      dialect,
    });
    assert.ok(!/ESCAPE/.test(sql), `${dialect} 不应出现 ESCAPE`);
  }
});

// ── 用户 SQL 的分号处理 ───────────────────────────────────────
test("用户 SQL 末尾分号被剥掉（含 ;\\n 与 ; -- 注释）", () => {
  for (const userSql of [USER + ";", USER + ";\n", USER + "; -- 注释"]) {
    const sql = buildPageSql({
      userSql,
      sort: [],
      filters: [],
      page: 0,
      pageSize: 10,
      dialect: "mysql",
    });
    assert.strictEqual(
      sql,
      "SELECT * FROM (SELECT id, name FROM users) AS dbx_page LIMIT 10 OFFSET 0",
      JSON.stringify(userSql),
    );
    assert.ok(!/;/.test(sql), "包装 SQL 内不应残留分号");
  }
});

test("stripTrailingSemicolon：内部的分号不动", () => {
  assert.strictEqual(stripTrailingSemicolon("SELECT 1; SELECT 2"), "SELECT 1; SELECT 2");
  assert.strictEqual(stripTrailingSemicolon("SELECT 'a;b'"), "SELECT 'a;b'");
});

// ── 10 个操作符 ───────────────────────────────────────────────
function whereOf(op, value, dialect = "mysql") {
  const sql = buildPageSql({
    userSql: USER,
    sort: [],
    filters: [{ column: "c", op, value }],
    page: 0,
    pageSize: 1,
    dialect,
  });
  const m = /\bWHERE (.+?) LIMIT/.exec(sql);
  assert.ok(m, `没找到 WHERE 子句：${sql}`);
  return m[1];
}

test("操作符：eq / ne 生成 = 与 <>", () => {
  assert.strictEqual(whereOf("eq", 5), "`c` = 5");
  assert.strictEqual(whereOf("ne", 5), "`c` <> 5");
  assert.strictEqual(whereOf("eq", "x"), "`c` = 'x'");
});

test("操作符：gt / gte / lt / lte", () => {
  assert.strictEqual(whereOf("gt", 1), "`c` > 1");
  assert.strictEqual(whereOf("gte", 1), "`c` >= 1");
  assert.strictEqual(whereOf("lt", 1), "`c` < 1");
  assert.strictEqual(whereOf("lte", 1), "`c` <= 1");
});

test("操作符：isNull / isNotNull 不带值", () => {
  assert.strictEqual(whereOf("isNull"), "`c` IS NULL");
  assert.strictEqual(whereOf("isNotNull"), "`c` IS NOT NULL");
});

test("操作符：contains / startsWith 走 LIKE", () => {
  assert.strictEqual(whereOf("contains", "ab"), "`c` LIKE '%ab%'");
  assert.strictEqual(whereOf("startsWith", "ab"), "`c` LIKE 'ab%'");
});

test("多个过滤按 AND 连接", () => {
  const sql = buildPageSql({
    userSql: USER,
    sort: [],
    filters: [
      { column: "a", op: "eq", value: 1 },
      { column: "b", op: "isNull" },
    ],
    page: 0,
    pageSize: 1,
    dialect: "mysql",
  });
  assert.ok(sql.includes("WHERE `a` = 1 AND `b` IS NULL"), sql);
});

// ── LIKE 转义（静默放大结果集的那一类） ──────────────────────
test("LIKE 转义：值 50% → '%50\\%%'", () => {
  // LIKE 层把 `%` 转义成 `\%`；mysql 字面量层再翻倍反斜杠 → 源码里两条反斜杠
  assert.strictEqual(whereOf("contains", "50%"), "`c` LIKE '%50\\\\%%'");
});

test("LIKE 转义：值 a_b → '%a\\_b%'", () => {
  // 同上：mysql 字面量层再翻倍一次反斜杠
  assert.strictEqual(whereOf("contains", "a_b"), "`c` LIKE '%a\\\\_b%'");
});

test("LIKE 转义：值含反斜杠 → 先翻倍再拼（mysql 字面量层再翻一次）", () => {
  // 用户值 `a\b`：LIKE 层把 \ 变成 \\（模式串是 a\\b），
  // 再交给 sqlLiteral —— mysql 字面量层把每个 \ 再翻倍 → 源码里是四条反斜杠。
  assert.strictEqual(whereOf("contains", "a\\b"), "`c` LIKE '%a\\\\\\\\b%'");
});

test("LIKE 转义：pg 方言同样处理元字符（字面量层不翻倍）", () => {
  assert.strictEqual(whereOf("contains", "50%", "pg"), '"c" LIKE \'%50\\%%\'');
  assert.strictEqual(whereOf("contains", "a\\b", "pg"), "\"c\" LIKE '%a\\\\b%'");
});

test("LIKE 转义：startsWith 同样转义", () => {
  assert.strictEqual(whereOf("startsWith", "a_b"), "`c` LIKE 'a\\\\_b%'");
});

// ── 排序 ──────────────────────────────────────────────────────
test("多列排序按传入顺序拼接，dir 默认 asc", () => {
  const sql = buildPageSql({
    userSql: USER,
    sort: [
      { column: "a", dir: "desc" },
      { column: "b", dir: "asc" },
      { column: "c" },
    ],
    filters: [],
    page: 0,
    pageSize: 10,
    dialect: "mysql",
  });
  assert.ok(sql.includes("ORDER BY `a` DESC, `b` ASC, `c` ASC"), sql);
});

// ── count ─────────────────────────────────────────────────────
test("buildCountSql：计数子查询带过滤、不带排序与分页", () => {
  const sql = buildCountSql({
    userSql: USER + ";",
    sort: [{ column: "name", dir: "desc" }],
    filters: [{ column: "id", op: "gte", value: 5 }],
    dialect: "mysql",
  });
  assert.strictEqual(
    sql,
    "SELECT COUNT(*) FROM (SELECT id, name FROM users) AS dbx_count WHERE `id` >= 5",
  );
});

test("buildCountSql：无过滤时不出现 WHERE", () => {
  const sql = buildCountSql({ userSql: USER, sort: [], filters: [], dialect: "sqlite" });
  assert.strictEqual(sql, "SELECT COUNT(*) FROM (SELECT id, name FROM users) AS dbx_count");
});

// ── isProbablySelect ─────────────────────────────────────────
test("isProbablySelect：正样本 10 类为真", () => {
  const positives = [
    "SELECT * FROM t",
    "  select 1",
    "SELECT\n * FROM t",
    "-- 注释\nSELECT 1",
    "/* 块注释 */ SELECT 1",
    "with x as (select 1) select * from x",
    "WITH RECURSIVE r AS (SELECT 1) SELECT * FROM r",
    "SHOW TABLES",
    "describe t",
    "EXPLAIN SELECT 1",
    "desc t",
  ];
  for (const sql of positives) {
    assert.strictEqual(isProbablySelect(sql), true, JSON.stringify(sql));
  }
});

test("isProbablySelect：负样本（写操作 / DDL / 空 / 非字符串）为假", () => {
  const negatives = [
    "UPDATE t SET a = 1",
    "insert into t values (1)",
    "DELETE FROM t",
    "CREATE TABLE t (a int)",
    "alter table t add column b int",
    "DROP TABLE t",
    "truncate table t",
    "CALL proc()",
    "GRANT ALL ON t TO u",
    "SET NAMES utf8",
    "use db",
    "",
    "   ",
    null,
    undefined,
    42,
    "-- 注释\nUPDATE t SET a = 1",
  ];
  for (const sql of negatives) {
    assert.strictEqual(isProbablySelect(sql), false, JSON.stringify(sql));
  }
});
