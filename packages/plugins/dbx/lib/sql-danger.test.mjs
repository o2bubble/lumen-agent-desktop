// ── 手动执行危险 SQL 的判定（服务端与面板共用一份）──
//
// 运行: cd packages/plugins/dbx && node --test lib/sql-danger.test.mjs
//
// 判据从 spec 来（不是从实现来）：
//   · 名单与 ai-safety 的 DANGER_SQL + DANGER_SQL_EXTRA 同一份（复用，不复制）
//   · DELETE / UPDATE 该语句内无 WHERE → 危险
//   · 剥注释 + 剥字符串字面量后再判：`'drop me'` 不是语句，`/* DROP */` 也不算
//   · 解析拿不准（空串除外）一律危险 —— 误报代价是一次点击，漏报是数据
//
// 2026-12-02：UI 那份 `ui/src/lib/danger-sql.cjs` 并进来了。本文件同时吸收了
// 两边的用例与原来的跨层契约样本（同一批 SQL 两边必须同判），并补上只为
// 「合并后语义」存在的边界：反引号/方括号字面量、`#` 注释、反斜杠转义、
// `--` 后须空白、未知关键字 fail-closed。

import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { findDangerousStatements, maskSql, splitStatements } = require("./sql-danger.cjs");
const { DANGER_SQL, DANGER_SQL_EXTRA } = require("./ai-safety.cjs");

const kw = (sql) => findDangerousStatements(sql).map((d) => d.keyword);
const text = (sql) => findDangerousStatements(sql).map((d) => d.text);

// ── 基础：读/写与多语句 ───────────────────────────────────────────

test("空串与纯空白不报", () => {
  assert.deepStrictEqual(findDangerousStatements(""), []);
  assert.deepStrictEqual(findDangerousStatements("   \n\t  "), []);
  assert.deepStrictEqual(kw(";;"), []);
});

test("普通 SELECT 不报", () => {
  assert.deepStrictEqual(kw("SELECT * FROM users WHERE id = 1"), []);
  assert.deepStrictEqual(kw("INSERT INTO t VALUES (1)"), []);
});

test("多语句：首词是 SELECT 也要抓到后面的 DROP", () => {
  const r = findDangerousStatements("SELECT 1; DROP TABLE t");
  assert.deepStrictEqual(r.map((d) => d.keyword), ["DROP"]);
  assert.match(r[0].text, /DROP TABLE t/);
});

test("多条危险语句按出现顺序全部列出", () => {
  const r = findDangerousStatements("DROP TABLE a; SELECT 1; DELETE FROM b; ALTER TABLE c ADD d int");
  assert.deepStrictEqual(r.map((d) => d.keyword), ["DROP", "DELETE", "ALTER"]);
});

// ── 注释与字面量 ─────────────────────────────────────────────────

test("注释里的 DROP 不算（-- / 块注释 / #）", () => {
  assert.deepStrictEqual(kw("-- DROP TABLE t\nSELECT 1"), []);
  assert.deepStrictEqual(kw("/* DROP TABLE t; */ SELECT 1"), []);
  assert.deepStrictEqual(kw("SELECT 1 /* ; DROP TABLE t */"), []);
  assert.deepStrictEqual(kw("# DROP TABLE x\nSELECT 1"), []);
  assert.deepStrictEqual(kw("SELECT 1 -- ; DROP TABLE x"), []);
});

test("纯注释不弹窗", () => {
  assert.deepStrictEqual(kw("-- just a note"), []);
  assert.deepStrictEqual(kw("/* nothing */"), []);
});

test("字符串字面量里的关键字与分号不算", () => {
  assert.deepStrictEqual(kw("SELECT 'drop me' FROM t"), []);
  assert.deepStrictEqual(kw('SELECT "drop me" FROM t'), []);
  assert.deepStrictEqual(kw("SELECT `drop` FROM t"), []);
  assert.deepStrictEqual(kw("INSERT INTO t VALUES ('a; DROP TABLE t')"), []);
  assert.deepStrictEqual(kw("SELECT 'it''s fine'"), []);
  assert.deepStrictEqual(kw("INSERT INTO t VALUES ('it''s; DROP TABLE y')"), []);
});

test("反引号/方括号里的分号不切语句（MySQL / SQL Server 标识符）", () => {
  assert.deepStrictEqual(kw("SELECT 1 FROM `a;b`"), []);
  assert.deepStrictEqual(kw("SELECT 1 FROM [a;b]"), []);
  assert.deepStrictEqual(kw("DROP TABLE `t;x`"), ["DROP"]);
  // 展示的是原文，字面量不丢
  assert.deepStrictEqual(text("DROP TABLE `t;x`"), ["DROP TABLE `t;x`"]);
});

test("反斜杠转义的引号不提前闭合字符串", () => {
  // MySQL 口径：'a\'b; DROP TABLE t' 是一整个字面量
  assert.deepStrictEqual(kw("INSERT INTO t VALUES ('a\\'b; DROP TABLE t')"), []);
});

test("-- 后必须跟空白/行尾才算注释（a--b 是算式）", () => {
  assert.deepStrictEqual(kw("SELECT 1--2"), []);
  // 没有空白 → 不剥；关键是不把后面的语句一起吞掉
  assert.deepStrictEqual(kw("SELECT 1--2; DROP TABLE t"), ["DROP"]);
});

// ── WHERE 判定 ───────────────────────────────────────────────────

test("带 WHERE 的 UPDATE / DELETE 不报", () => {
  assert.deepStrictEqual(kw("UPDATE t SET a = 1 WHERE id = 2"), []);
  assert.deepStrictEqual(kw("DELETE FROM t WHERE id = 2"), []);
});

test("无 WHERE 的 UPDATE / DELETE 报", () => {
  assert.deepStrictEqual(kw("UPDATE t SET a = 1"), ["UPDATE"]);
  assert.deepStrictEqual(kw("DELETE FROM t"), ["DELETE"]);
});

test("WHERE 只在别的语句里出现，本语句仍判危险", () => {
  const r = findDangerousStatements("SELECT 1 WHERE x = 1; DELETE FROM t");
  assert.deepStrictEqual(r.map((d) => d.keyword), ["DELETE"]);
  assert.deepStrictEqual(kw("UPDATE t SET a=1; SELECT 1 WHERE 1=1"), ["UPDATE"]);
});

test("WHERE 只在字符串字面量里出现不算", () => {
  assert.deepStrictEqual(kw("UPDATE t SET note = 'no where here'"), ["UPDATE"]);
  assert.deepStrictEqual(kw("UPDATE t SET note='where'"), ["UPDATE"]);
});

// ── 名单 ─────────────────────────────────────────────────────────

test("与 AI 名单一致：DROP / TRUNCATE / ALTER / GRANT / CREATE / SET 都报", () => {
  for (const s of [
    "DROP TABLE t",
    "TRUNCATE TABLE t",
    "ALTER TABLE t ADD c int",
    "GRANT ALL ON *.* TO u",
    "CREATE TABLE t (id int)",
    "SET GLOBAL max_connections = 1",
    "RENAME TABLE a TO b",
  ]) {
    assert.strictEqual(findDangerousStatements(s).length, 1, `${s} 应报危险`);
  }
});

test("名单就是 ai-safety 的那两份，不另起一份", () => {
  for (const w of DANGER_SQL) {
    assert.deepStrictEqual(kw(`${w} x`), [w], `${w} 在 DANGER_SQL 里却未报`);
  }
  for (const w of DANGER_SQL_EXTRA) {
    assert.deepStrictEqual(kw(`${w} x`), [w], `${w} 在 DANGER_SQL_EXTRA 里却未报`);
  }
});

test("首关键字大小写不敏感，输出统一大写", () => {
  assert.deepStrictEqual(kw("drop table t"), ["DROP"]);
  assert.deepStrictEqual(kw("  Update t Set a = 1"), ["UPDATE"]);
});

// ── 返回形状 ─────────────────────────────────────────────────────

test("keyword / reason：命中的关键字本身，DELETE/UPDATE 没有 WHERE 有人话说明", () => {
  assert.strictEqual(findDangerousStatements("DROP TABLE t")[0].reason, "DROP");
  assert.strictEqual(findDangerousStatements("DELETE FROM t")[0].keyword, "DELETE");
  assert.match(findDangerousStatements("DELETE FROM t")[0].reason, /没有 WHERE/);
});

test("text 是**原文**片段（含字面量），但跳过前导注释", () => {
  const [d] = findDangerousStatements("-- 清理\nDROP TABLE t");
  assert.strictEqual(d.keyword, "DROP");
  assert.strictEqual(d.text, "DROP TABLE t", "前导注释不该出现在确认框的语句里");
  assert.deepStrictEqual(text("  DROP TABLE t;  "), ["DROP TABLE t"]);
});

test("解析拿不准（只有垃圾符号）按危险处理，并给出人话原因", () => {
  const [d] = findDangerousStatements("@@@");
  assert.strictEqual(d.keyword, "");
  assert.strictEqual(d.reason, "无法识别的语句");
});

// ── maskSql / splitStatements（.sql 文件数语句复用这套语义）────────

test("maskSql：等长替换（偏移不变），字面量/注释内容不残留", () => {
  const sql = "SELECT 'a;b' -- note\nFROM t";
  const masked = maskSql(sql);
  assert.strictEqual(masked.length, sql.length);
  assert.doesNotMatch(masked, /a;b|note/);
  assert.match(masked, /SELECT/);
});

test("splitStatements：返回带偏移的片段，字面量里的分号不切", () => {
  const raw = "SELECT 'a;b'; DROP TABLE t";
  const spans = splitStatements(maskSql(raw));
  assert.strictEqual(spans.length, 2);
  assert.strictEqual(raw.slice(spans[1].start, spans[1].end).trim(), "DROP TABLE t");
});

test("splitStatements：纯空白段跳过", () => {
  assert.deepStrictEqual(splitStatements(maskSql(";; ; ")).length, 0);
});

// ── 原跨层契约样本（单一实现后仍保留，防将来又被拆成两份）────────

test("契约样本：同一批 SQL 的结论（原 danger-contract.test.mjs）", () => {
  const CASES = [
    ["SELECT 1", []],
    ["", []],
    ["SELECT 1; DROP TABLE t", ["DROP"]],
    ["SELECT 'a;b'; DELETE FROM t", ["DELETE"]],
    ["SELECT `drop` FROM t", []],
    ["UPDATE t SET a=1 WHERE id=2", []],
    ["UPDATE t SET a=1", ["UPDATE"]],
    ["DELETE FROM t WHERE id=3", []],
    ["DELETE FROM t", ["DELETE"]],
    ["INSERT INTO t VALUES(1)", []],
    ["CREATE TABLE x(id int)", ["CREATE"]],
    ["GRANT ALL ON *.* TO 'u'", ["GRANT"]],
    ["SET GLOBAL a=1", ["SET"]],
    ["/* x */ ; DROP TABLE t", ["DROP"]],
    ["-- DROP me\nSELECT 1", []],
  ];
  for (const [sql, expected] of CASES) {
    assert.deepStrictEqual(kw(sql), expected, JSON.stringify(sql));
  }
});
