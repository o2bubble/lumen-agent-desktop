// 手动执行危险 SQL 判定 —— 纯逻辑测试
// 运行: node --test src/lib/danger-sql.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { findDangerousStatements } from "./danger-sql.cjs";

const hit = (sql) => findDangerousStatements(sql).map((s) => s.sql);

test("普通读/写不危险", () => {
  assert.deepEqual(hit("SELECT 1"), []);
  assert.deepEqual(hit("SELECT * FROM t"), []);
  assert.deepEqual(hit("INSERT INTO t VALUES (1)"), []);
  assert.deepEqual(hit("UPDATE t SET a=1 WHERE id=2"), []);
  assert.deepEqual(hit("DELETE FROM t WHERE id=2"), []);
  assert.deepEqual(hit(""), []);
  assert.deepEqual(hit("   \n\t "), []);
});

test("DROP/TRUNCATE/ALTER 危险", () => {
  assert.equal(hit("DROP TABLE t").length, 1);
  assert.equal(hit("TRUNCATE TABLE t").length, 1);
  assert.equal(hit("ALTER TABLE t ADD COLUMN c INT").length, 1);
});

test("UPDATE/DELETE 无 WHERE 危险，有 WHERE 不危险", () => {
  assert.equal(hit("UPDATE t SET a=1").length, 1);
  assert.equal(hit("DELETE FROM t").length, 1);
  assert.deepEqual(hit("UPDATE t SET a=1 WHERE id=2"), []);
  assert.deepEqual(hit("DELETE FROM t WHERE id=2"), []);
});

test("只判首词会漏 —— SELECT 1; DROP TABLE t 必须命中", () => {
  const r = hit("SELECT 1; DROP TABLE t");
  assert.equal(r.length, 1);
  assert.match(r[0], /DROP TABLE t/);
});

test("多语句：每一条危险都要列出", () => {
  const r = hit("DROP TABLE a; SELECT 1; DELETE FROM b; UPDATE c SET x=1");
  assert.equal(r.length, 3);
});

test("字符串字面量里的关键字不算", () => {
  assert.deepEqual(hit("SELECT 'DROP TABLE x'"), []);
  assert.deepEqual(hit(`SELECT "delete from t"`), []);
  assert.deepEqual(hit("SELECT 'a; DROP TABLE x'"), []);
  assert.deepEqual(hit("INSERT INTO t VALUES ('it''s; DROP TABLE y')"), []);
});

test("注释里的关键字不算", () => {
  assert.deepEqual(hit("-- DROP TABLE x\nSELECT 1"), []);
  assert.deepEqual(hit("/* DROP TABLE x */ SELECT 1"), []);
  assert.deepEqual(hit("# DROP TABLE x\nSELECT 1"), []);
  assert.deepEqual(hit("SELECT 1 -- ; DROP TABLE x"), []);
});

test("WHERE 只算本条语句的，不跨语句借用", () => {
  const r = hit("UPDATE t SET a=1; SELECT 1 WHERE 1=1");
  assert.equal(r.length, 1, "UPDATE 没有 WHERE，不能因为下一条的 WHERE 放过它");
});

test("字符串里的 where 不算 WHERE 子句", () => {
  assert.equal(hit("UPDATE t SET note='where'").length, 1);
});

test("返回的 sql 是原文片段（保留字面量）", () => {
  const r = findDangerousStatements("  DROP TABLE t;  ");
  assert.equal(r[0].sql, "DROP TABLE t");
});

test("原因串", () => {
  assert.equal(findDangerousStatements("DROP TABLE t")[0].reason, "DROP");
  assert.match(findDangerousStatements("DELETE FROM t")[0].reason, /DELETE/);
});

test("纯注释不弹窗", () => {
  assert.deepEqual(hit("-- just a note"), []);
  assert.deepEqual(hit("/* nothing */"), []);
});
