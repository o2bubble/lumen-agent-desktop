// ── 脚本结果逐条视图的纯逻辑 ──────────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/script-result.test.mjs
//
// 断言全部按 spec 的 P2 / D2 写：
//   · 默认选中**第一条出错**的语句；全成功选第 1 条
//   · 「停在」的那条若引擎没标 error，也算出错（后面根本没执行，不能假装成功）
//   · 提示里**不编造**「还有 N 条未执行」—— 引擎不给总数

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  defaultStatementIndex,
  stoppedHint,
  capNotice,
} = require("./script-result.cjs");

/** 造一条语句结果（只关心 index 与 kind，其余字段对这几条判断无关）。 */
const st = (index, kind) => ({ index, kind });

test("全成功（都是 table / message）→ 选第一条（下标 0）", () => {
  const statements = [st(0, "table"), st(1, "message"), st(2, "table")];
  assert.equal(defaultStatementIndex(statements), 0);
});

test("中间一条出错 → 选那条出错语句的位置，不是它的 index 字段", () => {
  // 注意：出错的是数组里的第 2 条，它的 index 字段故意写成 99，
  // 选择器用的是**数组位置**（statements[key]），所以必须返回 1 而不是 99。
  const statements = [st(0, "table"), st(99, "error"), st(2, "table")];
  assert.equal(defaultStatementIndex(statements), 1);
});

test("停在第 N 条但它没被标成 error（引擎没给 execution_error）→ 仍算出错", () => {
  // 引擎停止时只返回前 N 条、不会补一条 error 结果。这时「停在那」是唯一的错误信号，
  // 不能因为 kind 不是 error 就默认跳到第 1 条 —— 那会假装成功。
  const statements = [st(0, "table"), st(1, "message"), st(2, "message")];
  assert.equal(defaultStatementIndex(statements, 2), 2);
});

test("既没有 error 也没有 stoppedAtIndex → 第 1 条", () => {
  const statements = [st(0, "message"), st(1, "message")];
  assert.equal(defaultStatementIndex(statements), 0);
});

test("空语句列表 → 0（不崩）", () => {
  assert.equal(defaultStatementIndex([]), 0);
});

test("全部执行完 → stoppedHint 返回 null（不显示停止提示）", () => {
  assert.equal(stoppedHint(undefined), null);
  assert.equal(stoppedHint(null), null);
});

test("停在第 N 条 → 提示「在第 N 条处停止」并说明后面未执行", () => {
  const hint = stoppedHint(2);
  assert.match(hint, /第 3 条处停止/);
  assert.match(hint, /后面.*未执行/);
});

test("停止提示里**不出现**任何「还有 N 条 / 剩余」这类编造的数字（引擎不给总数）", () => {
  const hint = stoppedHint(1);
  assert.doesNotMatch(hint, /还有/);
  assert.doesNotMatch(hint, /剩余/);
  // 唯一允许出现的数字是「第 N 条」里的 N，另外不能有别的「数字+条」——
  // 「还有 3 条」会被这条抓住。
  const stripped = hint.replace(/第 \d+ 条/, "");
  assert.doesNotMatch(stripped, /\d+\s*条/);
});

test("capNotice：一行表恰好 100 行（= 上限）→ 提示「可能已达 100 行上限」", () => {
  // spec P2 验收：返回恰好 100 行时，不得让用户以为是全部数据
  const n = capNotice({ kind: "table", rows: new Array(100).fill([]) }, 100);
  assert.ok(n);
  assert.match(n, /100 行/);
});

test("capNotice：行数没到上限 → 不打扰（null）", () => {
  assert.equal(capNotice({ kind: "table", rows: new Array(12).fill([]) }, 100), null);
});

test("capNotice：非表格语句（message / error）→ null", () => {
  assert.equal(capNotice({ kind: "message" }, 100), null);
  assert.equal(capNotice({ kind: "error" }, 100), null);
});
