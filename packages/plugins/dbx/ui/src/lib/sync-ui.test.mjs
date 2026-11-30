// ── 结构同步对话框的纯逻辑（spec P0 / D1 / D3 / D5 / D6）──────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/sync-ui.test.mjs
//
// 断言全部按规格写，**不按实现写**：
//   · D1：方向默认不选（valueOfDirection / isDirectionChosen）
//   · D3：危险项只列不执行（partitionSkipped），且不混进可执行分组
//   · D5：失败文案是「在第 N 条失败，前 N-1 条已生效」，**不是**「执行失败」
//         —— 「执行失败」会被读成「什么都没发生」，而那是不实的
//   · D6：🟢 安全 / 🟠 可能失败或较慢 两组，计数与说明
//   · 未勾「我了解无法回滚」→ 执行按钮禁用；无语句 → 也禁用；执行中 → 禁用

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  partitionStatements,
  partitionSkipped,
  summarizePreview,
  canExecute,
  executeFailureText,
  executeSuccessText,
  DANGEROUS_CHANGE_KINDS,
  UNRECOVERABLE_NOTICE,
} = require("./sync-ui.cjs");

// ── D6：风险分组 ───────────────────────────────────────────────────

test("D6 安全/较慢两组各归各位，计数对得上", () => {
  const statements = [
    { kind: "createTable", table: "a", sql: "CREATE TABLE a ()", risk: "safe" },
    { kind: "addColumn", table: "b", sql: "ALTER ...", risk: "safe" },
    { kind: "addIndex", table: "c", sql: "ALTER ...", risk: "slow" },
    { kind: "addForeignKey", table: "d", sql: "ALTER ...", risk: "mayFail" },
    { kind: "addColumn", table: "e", sql: "ALTER ...", risk: "willFail" },
  ];
  const g = partitionStatements(statements);
  assert.equal(g.safe.length, 2, "safe 组只放 risk=safe 的两条");
  assert.equal(g.risky.length, 3, "slow / mayFail / willFail 都归「可能失败或较慢」");
  // 顺序保持原样（脚本顺序 = 执行顺序，不能被打乱）
  assert.deepEqual(
    g.risky.map((s) => s.table),
    ["c", "d", "e"],
  );
});

test("D6 未知 risk 也归到「较慢」而不是「安全」（宁可警告过头）", () => {
  const g = partitionStatements([{ kind: "addColumn", table: "x", sql: "s", risk: "??" }]);
  assert.equal(g.safe.length, 0);
  assert.equal(g.risky.length, 1);
});

test("summarizePreview 给两组数字 + 是否有任何可执行项", () => {
  const s = summarizePreview({
    statements: [
      { kind: "createTable", table: "a", sql: "s1", risk: "safe" },
      { kind: "addIndex", table: "b", sql: "s2", risk: "slow" },
    ],
    skipped: [{ table: "t", kind: "column", name: "col_a", reason: "改类型可能截断数据" }],
  });
  assert.equal(s.total, 2);
  assert.equal(s.safeCount, 1);
  assert.equal(s.riskyCount, 1);
  assert.equal(s.hasExecutable, true);
  assert.equal(s.skippedCount, 1);
});

test("只有危险项（无语句）→ hasExecutable=false（执行按钮要禁用）", () => {
  const s = summarizePreview({
    statements: [],
    skipped: [{ table: "t", kind: "column", name: "c", reason: "改类型可能截断数据" }],
  });
  assert.equal(s.total, 0);
  assert.equal(s.hasExecutable, false);
});


test('按 code 分组：文案变了也不影响分组（早先按 includes 会错）', () => {
  const skipped = [
    { table: 't1', kind: 'column', name: 'c1', reason: '随便什么新文案', code: 'typeChange' },
    { table: 't2', kind: 'table', name: 't2', reason: '改类型（这句不该影响分组）', code: 'targetOnly' },
  ];
  const p = partitionSkipped(skipped);
  assert.equal(p.typeChanges.length, 1, '靠 code 归到改类型');
  assert.equal(p.typeChanges[0].name, 'c1');
  assert.equal(p.targetOnly.length, 1, '文案里有改类型也不能把它拉到 typeChanges');
  assert.equal(p.targetOnly[0].name, 't2');
});

// ── D3：危险项只展示不执行 ─────────────────────────────────────────

test("D3 危险项按 code 分组 —— 不看 reason 文案", () => {
  const skipped = [
    { table: "t1", kind: "column", name: "col_a", reason: "改类型可能截断数据，请手工确认", code: "typeChange" },
    { table: "t2", kind: "column", name: "col_b", reason: "目标侧多出来的不自动删除", code: "targetOnly" },
    { table: "t3", kind: "index", name: "ix", reason: "索引定义不同，改索引可能影响性能，请手工确认", code: "definitionChanged" },
    { table: "t4", kind: "foreignKey", name: "fk", reason: "外键定义不同，请手工确认", code: "definitionChanged" },
    { table: "t5", kind: "table", name: "t5", reason: "目标侧多出来的不自动删除", code: "targetOnly" },
  ];
  const p = partitionSkipped(skipped);
  assert.equal(p.typeChanges.length, 1);
  assert.equal(p.typeChanges[0].name, "col_a");
  assert.equal(p.targetOnly.length, 2);
  assert.equal(p.other.length, 2);
  // 三类加起来 = 全部，没有丢项
  assert.equal(
    p.typeChanges.length + p.targetOnly.length + p.other.length,
    skipped.length,
  );
});

test("D3 危险项里没有任何可执行语句（只展示，不进 execute）", () => {
  // partitionSkipped 的输出只用于 UI 展示；它们**不属于** partitionStatements 的输入。
  // 这条钉住「危险项没有 sql 字段」这一事实：即便误传进 statements，也无法执行。
  const p = partitionSkipped([
    { table: "t", kind: "column", name: "c", reason: "改类型可能截断数据" },
  ]);
  for (const item of [...p.typeChanges, ...p.targetOnly, ...p.other]) {
    assert.equal(item.sql, undefined, "危险项不应带 sql（不可能被拿去执行）");
  }
});

test("DANGEROUS_CHANGE_KINDS 只点名 change 语义（不是加法）", () => {
  // 这是给图例用的：告诉用户「这些是改，不是加」。必须只含 change 类词。
  for (const k of DANGEROUS_CHANGE_KINDS) {
    assert.match(k, /改|change/i);
  }
});

// ── D5：如实报告 ──────────────────────────────────────────────────

test("D5 中途失败文案是「在第 N 条失败，前 N-1 条已生效」+ 数据库原始错误", () => {
  // 0-based stoppedAt=2 → 用户看到「第 3 条失败，前 2 条已生效」
  const text = executeFailureText({
    stoppedAt: 2,
    executed: [
      { index: 0, ok: true, kind: "createTable", table: "a" },
      { index: 1, ok: true, kind: "addColumn", table: "b" },
      { index: 2, ok: false, kind: "addIndex", table: "c", error: "Duplicate key name 'ix'" },
    ],
  });
  assert.match(text, /第\s*3\s*条失败/);
  assert.match(text, /前\s*2\s*条/);
  assert.match(text, /已生效/);
  assert.match(text, /Duplicate key name/);
  // 绝不能出现「执行失败」这种会被读成「什么都没发生」的措辞
  assert.doesNotMatch(text, /执行失败/);
});

test("D5 第一条就失败 → 「第 1 条失败，前面 0 条已生效」（不能编造成别的东西）", () => {
  const text = executeFailureText({
    stoppedAt: 0,
    executed: [{ index: 0, ok: false, kind: "createTable", table: "a", error: "Table 'a' already exists" }],
  });
  assert.match(text, /第\s*1\s*条失败/);
  assert.match(text, /0\s*条/);
  assert.doesNotMatch(text, /执行失败/);
  assert.match(text, /already exists/);
});

test("D5 全部成功才说「全部成功」，且带 N", () => {
  const text = executeSuccessText({
    allOk: true,
    total: 3,
    executed: [
      { index: 0, ok: true, kind: "createTable", table: "a" },
      { index: 1, ok: true, kind: "addIndex", table: "b" },
      { index: 2, ok: true, kind: "addForeignKey", table: "c" },
    ],
  });
  assert.match(text, /3\s*条全部执行成功/);
});

test("D5 没有 stoppedAt 但有条目失败（异常数据）→ 也走失败文案，绝不说全成功", () => {
  // 防御：只要存在 ok=false 的条目，就不能报「全部成功」
  const text = executeSuccessText({
    allOk: false,
    total: 2,
    executed: [
      { index: 0, ok: true, kind: "createTable", table: "a" },
      { index: 1, ok: false, kind: "addIndex", table: "b", error: "boom" },
    ],
  });
  // 这种形状不该被当成功渲染；返回的应能识别为「非全成功」
  assert.doesNotMatch(text, /全部执行成功/);
});

// ── D1 + 执行按钮闸门 ─────────────────────────────────────────────

test("D1 未勾「我了解无法回滚」→ 执行按钮禁用", () => {
  assert.equal(canExecute({ hasExecutable: true, acknowledged: false, busy: false }), false);
});

test("无语句 → 即便勾了也禁用（没有可执行的东西）", () => {
  assert.equal(canExecute({ hasExecutable: false, acknowledged: true, busy: false }), false);
});

test("执行中 → 禁用（防重复点）", () => {
  assert.equal(canExecute({ hasExecutable: true, acknowledged: true, busy: true }), false);
});

test("勾了 + 有语句 + 不在忙 → 可执行", () => {
  assert.equal(canExecute({ hasExecutable: true, acknowledged: true, busy: false }), true);
});

test("不可回滚警告文案点名「无法回滚」与「隐式提交」", () => {
  assert.match(UNRECOVERABLE_NOTICE, /无法回滚/);
  assert.match(UNRECOVERABLE_NOTICE, /隐式提交/);
});
