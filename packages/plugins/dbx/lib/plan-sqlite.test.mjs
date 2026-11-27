// ── SQLite 执行计划：EXPLAIN QUERY PLAN 行数组 → PlanNode 树 ──
//
// 运行: cd packages/plugins/dbx && node --test lib/plan-sqlite.test.mjs
//
// 输入行固定 4 列：[id, parent, notused, detail]。
// 用例按 ticket 02 的验收清单；判定规则见 spec D2。

import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildSqlitePlan } = require("./plan-sqlite.cjs");

// 4 列行构造小工具（notused 恒为 0）
const row = (id, parent, detail) => [id, parent, 0, detail];

// 递归收集整棵树的 detail（含虚拟根与非根节点）
function allNodes(node, acc = []) {
  if (!node) return acc;
  acc.push(node);
  for (const c of node.children) allNodes(c, acc);
  return acc;
}

// ── 规格里的真实样本（500 行 orders + 索引）──────────────────────────
test("真实样本：4 个根节点，SEARCH 不标 full-scan，GROUP BY/ORDER BY 各带警告", () => {
  const plan = buildSqlitePlan([
    row(9, 0, "SEARCH o USING INDEX idx_orders_created (created_at>?)"),
    row(13, 0, "SEARCH u USING INTEGER PRIMARY KEY (rowid=?)"),
    row(16, 0, "USE TEMP B-TREE FOR GROUP BY"),
    row(58, 0, "USE TEMP B-TREE FOR ORDER BY"),
  ]);

  // 4 个根 → 虚拟根包住
  assert.strictEqual(plan.id, "root");
  assert.strictEqual(plan.label, "QUERY PLAN");
  assert.strictEqual(plan.children.length, 4);
  assert.deepStrictEqual(
    plan.children.map((n) => n.id),
    ["9", "13", "16", "58"],
  );

  const byId = new Map(plan.children.map((n) => [n.id, n]));
  assert.deepStrictEqual(byId.get("9").warnings, []);
  assert.deepStrictEqual(byId.get("13").warnings, []);
  assert.strictEqual(byId.get("16").warnings.includes("temp-table"), true);
  assert.strictEqual(byId.get("16").warnings.includes("filesort"), false);
  assert.strictEqual(byId.get("58").warnings.includes("filesort"), true);
  assert.strictEqual(byId.get("58").warnings.includes("temp-table"), false);

  // label = 第一个空格前的内容；detail = 原文
  assert.strictEqual(byId.get("9").label, "SEARCH");
  assert.strictEqual(byId.get("16").label, "USE");
  assert.strictEqual(
    byId.get("9").detail,
    "SEARCH o USING INDEX idx_orders_created (created_at>?)",
  );
});

// ── 两级树：子节点挂在 parent 下 ────────────────────────────────────
test("两级树：parent 指向 1 的行挂在 1 下，且只有一个根时直接返回根", () => {
  const plan = buildSqlitePlan([
    row(1, 0, "SCAN t"),
    row(2, 1, "SEARCH u USING INDEX idx_u (u_id=?)"),
  ]);

  // 只有一个根 → 不套虚拟根
  assert.strictEqual(plan.id, "1");
  assert.strictEqual(plan.label, "SCAN");
  assert.strictEqual(plan.children.length, 1);
  assert.strictEqual(plan.children[0].id, "2");
  assert.strictEqual(plan.children[0].label, "SEARCH");
  assert.deepStrictEqual(plan.children[0].warnings, []);
});

// ── SCAN 的三个变体 ────────────────────────────────────────────────
test("裸 SCAN t → full-scan", () => {
  const plan = buildSqlitePlan([row(1, 0, "SCAN t")]);
  assert.deepStrictEqual(plan.warnings, ["full-scan"]);
});

test("SCAN t USING INDEX i → 无警告（走了索引）", () => {
  const plan = buildSqlitePlan([row(1, 0, "SCAN t USING INDEX idx_t (a=?)")]);
  assert.deepStrictEqual(plan.warnings, []);
});

// 用户 2026-11-27 拍板：覆盖索引已避免回表，不算全表扫描
test("SCAN t USING COVERING INDEX i → 无警告（覆盖索引，用户拍板）", () => {
  const plan = buildSqlitePlan([row(1, 0, "SCAN t USING COVERING INDEX idx_t (a)")]);
  assert.deepStrictEqual(plan.warnings, []);
});

// 防「SCAN 出现在句子中间」被误判
test("SCAN 不在开头（如 SEARCH / 中间出现）不标 full-scan", () => {
  const plan = buildSqlitePlan([row(1, 0, "SEARCH t USING INDEX idx_t (a=?)")]);
  assert.deepStrictEqual(plan.warnings, []);
});

// ── 空输入 ─────────────────────────────────────────────────────────
test("空数组 → null（不是空树）", () => {
  assert.strictEqual(buildSqlitePlan([]), null);
});

// ── parent 指向不存在的 id ─────────────────────────────────────────
test("parent 指向不存在的 id → 节点不丢，挂根层并在 detail 说明", () => {
  const plan = buildSqlitePlan([
    row(1, 0, "SCAN t"),
    row(2, 99, "SEARCH u USING INDEX idx_u (u_id=?)"),
  ]);

  // 两个根（1 与孤儿 2）→ 虚拟根
  assert.strictEqual(plan.id, "root");
  assert.strictEqual(plan.children.length, 2);

  const nodes = allNodes(plan);
  const orphan = byId(nodes, "2");
  assert.ok(orphan, "孤儿节点不能丢");
  // 原 detail 保留，并追加说明
  assert.match(orphan.detail, /SEARCH u USING INDEX idx_u \(u_id=\?\)/);
  assert.match(orphan.detail, /父节点 99 不存在/);
});

// ── 重复 id：保留第一个，丢弃数量写进 detail ────────────────────────
test("重复 id → 保留第一个，detail 追加丢弃行数（不是静默吞掉）", () => {
  const plan = buildSqlitePlan([
    row(1, 0, "SCAN t"),
    row(1, 0, "SCAN t AGAIN"),
    row(1, 0, "SCAN t ONCE MORE"),
    row(2, 1, "SEARCH u USING INDEX idx_u (u_id=?)"),
  ]);

  // 表 t 的三行同一 id → 一个根节点，丢弃 2 行；子节点照常挂上
  assert.strictEqual(plan.id, "1");
  assert.deepStrictEqual(
    plan.children.map((n) => n.id),
    ["2"],
  );
  assert.match(plan.detail, /^SCAN t /, "保留的是第一行");
  assert.match(plan.detail, /有 2 行重复 id 被丢弃/);
  // 只追加一次
  assert.strictEqual(plan.detail.match(/重复 id 被丢弃/g).length, 1);
});

// ── 多根 → 虚拟根包住 ──────────────────────────────────────────────
test("多根 → 虚拟根 { id:'root', label:'QUERY PLAN' } 包住", () => {
  const plan = buildSqlitePlan([row(1, 0, "SCAN a"), row(2, 0, "SCAN b")]);
  assert.strictEqual(plan.id, "root");
  assert.strictEqual(plan.label, "QUERY PLAN");
  assert.deepStrictEqual(plan.warnings, []);
  assert.deepStrictEqual(
    plan.children.map((n) => n.id),
    ["1", "2"],
  );
});

function byId(nodes, id) {
  return nodes.find((n) => n.id === id);
}
