// ── 执行计划：语句校验 + 方言分派（纯逻辑，零依赖）──
//
// 运行: cd packages/plugins/dbx && node --test lib/plan-sql.test.mjs
//
// ## 为什么这层单独钉死
//
// EXPLAIN 前缀是**拼在用户 SQL 前面**的，校验漏了就是 SQL 逃逸：
//   · 多个语句（`SELECT 1; DROP TABLE t`）→ 后半段会被引擎真的执行；
//   · 不以查询关键字开头（`SET x=1`、`PRAGMA ...`）→ 根本没东西可解释，
//     或者改了会话状态。
//
// 所以校验只做「单语句 + 首关键字白名单」两件事（spec D7）：**不做**关键字
// 黑名单（注释里的 DROP 不该被拦），**不做** SQL 结构正则。
// 所有期望值按 ticket 表格手写，不调用被测函数重算。

import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { validateExplainTarget, planStatement } = require("./plan-sql.cjs");

// ── 校验：放行的六种首关键字 ────────────────────────────────────
test("校验：SELECT / CTE / INSERT（大小写不敏感）通过，sql 原样返回", () => {
  const cases = [
    ["SELECT * FROM t", "SELECT * FROM t"],
    ["WITH x AS (SELECT 1) SELECT * FROM x", "WITH x AS (SELECT 1) SELECT * FROM x"],
    ["insert into t values (1)", "insert into t values (1)"],
    ["UPDATE t SET a = 1", "UPDATE t SET a = 1"],
    ["DELETE FROM t", "DELETE FROM t"],
    ["REPLACE INTO t VALUES (1)", "REPLACE INTO t VALUES (1)"],
  ];
  for (const [input, expected] of cases) {
    const r = validateExplainTarget(input);
    assert.strictEqual(r.ok, true, `${input} 应通过，实际：${r.reason}`);
    assert.strictEqual(r.sql, expected, input);
  }
});

test("校验：首尾空白去掉；末尾单个分号剥掉", () => {
  assert.deepStrictEqual(validateExplainTarget("  select 1  "), { ok: true, sql: "select 1" });
  assert.deepStrictEqual(validateExplainTarget("SELECT 1;"), { ok: true, sql: "SELECT 1" });
  assert.deepStrictEqual(validateExplainTarget("SELECT 1;  \n"), { ok: true, sql: "SELECT 1" });
});

// spec D7 的白名单只认「首关键字」，没有「前面可以有个 `(`」这条 —— 不额外放行
test("校验：首关键字前有左括号 → 拒绝（spec D7 没有这条放行）", () => {
  const r = validateExplainTarget("(SELECT 1)");
  assert.strictEqual(r.ok, false, "`(SELECT 1)` 应被拒");
  assert.ok(typeof r.reason === "string" && r.reason.length > 0);
});

// ── 校验：拒绝 ────────────────────────────────────────────────
// 末尾分号剥掉后内部还有分号 = 多语句。这是**唯一**挡得住
// `SELECT 1; DROP TABLE t` 的规则，所以单独钉死。
test("校验：多语句拒绝（内部还有分号）", () => {
  for (const input of ["SELECT 1; DROP TABLE t", "SELECT 1;; ", "SELECT 1;SELECT 2;"]) {
    const r = validateExplainTarget(input);
    assert.strictEqual(r.ok, false, `应拒绝：${input}`);
    assert.ok(typeof r.reason === "string" && r.reason.length > 0, `reason 不能为空：${input}`);
  }
});

test("校验：首关键字不在白名单 → 拒绝，reason 带上看到的关键字", () => {
  const cases = [
    ["DROP TABLE t", /DROP/i],
    ["SET x=1", /SET/i],
    ["PRAGMA table_info(t)", /PRAGMA/i],
    ["EXPLAIN SELECT 1", /EXPLAIN/i],
    ["show tables", /show/i],
  ];
  for (const [input, kw] of cases) {
    const r = validateExplainTarget(input);
    assert.strictEqual(r.ok, false, `应拒绝：${input}`);
    assert.match(r.reason, kw, `reason 应提到实际首关键字：${r.reason}`);
  }
});

test("校验：空串 / 只有空白 / 只有分号 → 拒绝", () => {
  for (const input of ["", "   ", "\n\t ", ";"]) {
    const r = validateExplainTarget(input);
    assert.strictEqual(r.ok, false, `应拒绝：${JSON.stringify(input)}`);
    assert.ok(typeof r.reason === "string" && r.reason.length > 0, "reason 不能为空");
  }
});

// 黑名单不该存在：注释里出现 DROP 不影响放行（首关键字是 SELECT）
test("校验：不做关键字黑名单 —— SELECT 后跟注释里的 DROP 仍通过", () => {
  const r = validateExplainTarget("SELECT 1 -- DROP TABLE t");
  assert.strictEqual(r.ok, true, r.reason);
});

test("校验：非字符串输入不抛错，返回 ok:false", () => {
  for (const input of [null, undefined, 42, {}]) {
    const r = validateExplainTarget(input);
    assert.strictEqual(r.ok, false, `应拒绝：${JSON.stringify(input)}`);
  }
});

// ── 方言分派 ──────────────────────────────────────────────────
test("分派：sqlite / sqlite3 → EXPLAIN QUERY PLAN", () => {
  assert.strictEqual(planStatement("sqlite", "SELECT 1"), "EXPLAIN QUERY PLAN SELECT 1");
  assert.strictEqual(planStatement("sqlite3", "SELECT 1"), "EXPLAIN QUERY PLAN SELECT 1");
  assert.strictEqual(planStatement("  SQLite ", "SELECT 1"), "EXPLAIN QUERY PLAN SELECT 1");
});

test("分派：mysql / mariadb → EXPLAIN FORMAT=JSON（大小写混合也认）", () => {
  assert.strictEqual(planStatement("mysql", "SELECT 1"), "EXPLAIN FORMAT=JSON SELECT 1");
  assert.strictEqual(planStatement("MySQL", "SELECT 1"), "EXPLAIN FORMAT=JSON SELECT 1");
  assert.strictEqual(planStatement("mariadb", "SELECT 1"), "EXPLAIN FORMAT=JSON SELECT 1");
});

// PG 本版不支持（无法验证），以及一切不认识/空值 → null，不抛错、不猜默认
test("分派：postgres / pg / 未知 / null / undefined → null", () => {
  for (const d of ["postgres", "pg", "postgresql", "oracle", "", null, undefined, 42, {}]) {
    assert.strictEqual(planStatement(d, "SELECT 1"), null, `planStatement(${JSON.stringify(d)})`);
  }
});
