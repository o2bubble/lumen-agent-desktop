// ── 面板手动执行：危险 SQL 扫描（整段，不是只判首词）──
//
// 运行: cd packages/plugins/dbx && node --test lib/sql-danger.test.mjs
//
// spec `.scratch/dbx-structure/spec.md`「危险 SQL 确认」：编辑框里可能是多语句，
// 所以必须逐条扫。判据从 spec 来（不是从实现来）：
//   · 名单与 ai-safety 的 DANGER_SQL + DANGER_SQL_EXTRA 同一份（复用，不复制）
//   · DELETE / UPDATE 该语句内无 WHERE → 危险
//   · 剥注释 + 剥字符串字面量后再判：`'drop me'` 不是语句，`/* DROP */` 也不算
//   · 解析拿不准（空串除外）一律危险 —— 误报代价是一次点击，漏报是数据

import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { findDangerousStatements } = require("./sql-danger.cjs");
const { DANGER_SQL, DANGER_SQL_EXTRA } = require("./ai-safety.cjs");

const kw = (sql) => findDangerousStatements(sql).map((d) => d.keyword);

test("空串与纯空白不报", () => {
  assert.deepStrictEqual(findDangerousStatements(""), []);
  assert.deepStrictEqual(findDangerousStatements("   \n\t  "), []);
});

test("普通 SELECT 不报", () => {
  assert.deepStrictEqual(kw("SELECT * FROM users WHERE id = 1"), []);
});

test("多语句：首词是 SELECT 也要抓到后面的 DROP", () => {
  const r = findDangerousStatements("SELECT 1; DROP TABLE t");
  assert.deepStrictEqual(r.map((d) => d.keyword), ["DROP"]);
  assert.match(r[0].text, /DROP TABLE t/);
});

test("注释里的 DROP 不算", () => {
  assert.deepStrictEqual(kw("-- DROP TABLE t\nSELECT 1"), []);
  assert.deepStrictEqual(kw("/* DROP TABLE t; */ SELECT 1"), []);
  assert.deepStrictEqual(kw("SELECT 1 /* ; DROP TABLE t */"), []);
});

test("字符串字面量里的关键字与分号不算", () => {
  assert.deepStrictEqual(kw("SELECT 'drop me' FROM t"), []);
  assert.deepStrictEqual(kw('SELECT "drop me" FROM t'), []);
  assert.deepStrictEqual(kw("INSERT INTO t VALUES ('a; DROP TABLE t')"), []);
  assert.deepStrictEqual(kw("SELECT 'it''s fine'"), []);
});

test("带 WHERE 的 UPDATE / DELETE 不报", () => {
  assert.deepStrictEqual(kw("UPDATE t SET a = 1 WHERE id = 2"), []);
  assert.deepStrictEqual(kw("DELETE FROM t WHERE id = 2"), []);
});

test("无 WHERE 的 UPDATE / DELETE 报", () => {
  assert.deepStrictEqual(kw("UPDATE t SET a = 1"), ["UPDATE"]);
  assert.deepStrictEqual(kw("DELETE FROM t"), ["DELETE"]);
});

test("WHERE 只在别的语句里出现，本语句仍判危险", () => {
  // 整段里有 WHERE，但那条 DELETE 自己没有 —— 按语句判，不是按整段判
  const r = findDangerousStatements("SELECT 1 WHERE x = 1; DELETE FROM t");
  assert.deepStrictEqual(r.map((d) => d.keyword), ["DELETE"]);
});

test("WHERE 只在字符串字面量里出现不算", () => {
  assert.deepStrictEqual(kw("UPDATE t SET note = 'no where here'"), ["UPDATE"]);
});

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
  // 普通写不是危险（spec：INSERT / 带 WHERE 的写不受影响）
  assert.deepStrictEqual(kw("INSERT INTO t VALUES (1)"), []);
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

test("text 是剥掉注释/字符串后的可读语句，便于放进确认框", () => {
  const [d] = findDangerousStatements("-- 清理\nDROP TABLE t");
  assert.strictEqual(d.keyword, "DROP");
  assert.doesNotMatch(d.text, /清理/);
  assert.match(d.text, /DROP TABLE t/);
});

test("多条危险语句按出现顺序全部列出", () => {
  const r = findDangerousStatements("DROP TABLE a; SELECT 1; DELETE FROM b; ALTER TABLE c ADD d int");
  assert.deepStrictEqual(r.map((d) => d.keyword), ["DROP", "DELETE", "ALTER"]);
});

test("解析拿不准（只有垃圾符号）按危险处理", () => {
  // 空语句（仅由分号/空白组成）跳过，但一个没有可识别首词的语句要报
  assert.deepStrictEqual(kw(";;"), []);
  assert.strictEqual(findDangerousStatements("@@@").length, 1);
});
