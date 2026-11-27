// ── SQLite 执行计划：EXPLAIN QUERY PLAN 行数组 → PlanNode 树（纯函数，零依赖）──
//
// 输入行固定 4 列：[id, parent, notused, detail]（spec 「技术前提」实测）。
// 输出是 spec D1 的统一中间表示 PlanNode（与 MySQL 解析器同形状）。
//
// 规则（ticket 02）：
//  1. 按 parent 挂接；parent 指向不存在的 id → 挂根层并在 detail 注明，不丢节点
//  2. parent 为 0 或不存在的 id 的行都是根；多于一个根时套虚拟根 QUERY PLAN
//  3. label = detail 第一个空格前的内容；detail = 原文
//  4. 空输入 → null
//  5. 重复 id（不该发生）：保留第一个，把丢弃行数追加到该节点 detail，不静默吞掉
//  6. 警告（D2）：
//     - full-scan：以 `SCAN ` 开头，且不是 `... USING [COVERING] INDEX ...`
//       （覆盖索引已避免回表，用户 2026-11-27 拍板不标警告）
//     - filesort：含 `USE TEMP B-TREE FOR ORDER BY`
//     - temp-table：含 `USE TEMP B-TREE FOR GROUP BY`

"use strict";

// 行数组的列位（EXPLAIN QUERY PLAN 固定 4 列：[id, parent, notused, detail]）。
// 导出给 server.cjs 用 —— 那边按列位取行，别再手写魔数。
const ID = 0;
const PARENT = 1;
const DETAIL = 3;
const PLAN_COLS = Object.freeze({ ID, PARENT, DETAIL });

// `SCAN t USING [COVERING] INDEX i ...` —— 走了索引，不算全表扫描
const USING_INDEX = /\bUSING\s+(?:COVERING\s+)?INDEX\b/;

function str(v) {
  return v === null || v === undefined ? "" : String(v);
}

function warningsFor(detail) {
  const warnings = [];
  if (detail.startsWith("SCAN ") && !USING_INDEX.test(detail)) {
    warnings.push("full-scan");
  }
  if (detail.includes("USE TEMP B-TREE FOR ORDER BY")) warnings.push("filesort");
  if (detail.includes("USE TEMP B-TREE FOR GROUP BY")) warnings.push("temp-table");
  return warnings;
}

function labelFor(detail) {
  const i = detail.indexOf(" ");
  return i === -1 ? detail : detail.slice(0, i);
}

function buildSqlitePlan(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;

  // 先建全部节点，再挂接（parent 可能出现在子节点之后）
  const nodes = new Map(); // id 字符串 → PlanNode
  const dropped = new Map(); // 重复 id → 被丢弃的行数（记到该节点的 detail 上）
  for (const row of rows) {
    const id = str(row[ID]);
    const detail = str(row[DETAIL]);
    // 重复 id（不该发生）保留第一个，避免后到的覆盖已挂接的节点；
    // 丢弃数记下来，下面追加到该节点的 detail —— 静默吞掉会让用户以为计划完整
    if (nodes.has(id)) {
      dropped.set(id, (dropped.get(id) ?? 0) + 1);
      continue;
    }
    nodes.set(id, {
      id,
      label: labelFor(detail),
      detail,
      warnings: warningsFor(detail),
      children: [],
    });
  }

  // 重复 id 的提示一次性追加到节点 detail（只追加一次）
  for (const [id, n] of dropped) {
    const node = nodes.get(id);
    node.detail = `${node.detail} （有 ${n} 行重复 id 被丢弃）`;
  }

  // 挂接只看每个 id 的首行：重复行会让同一个节点被 push 两次（根会重复、
  // 多根时多套一层虚拟根）；丢弃数已记在 detail 上，不靠再走一遍
  const roots = [];
  const attached = new Set();
  for (const row of rows) {
    const id = str(row[ID]);
    if (attached.has(id)) continue;
    const node = nodes.get(id);
    if (!node) continue;
    attached.add(id);
    const parentId = str(row[PARENT]);
    if (parentId === "0" || !nodes.has(parentId)) {
      if (parentId !== "0") {
        // parent 指向不存在的 id：不丢节点，挂根层并说明
        node.detail = `${node.detail} （父节点 ${parentId} 不存在）`;
      }
      roots.push(node);
    } else {
      nodes.get(parentId).children.push(node);
    }
  }

  if (roots.length === 0) return null;
  if (roots.length === 1) return roots[0];
  return {
    id: "root",
    label: "QUERY PLAN",
    detail: undefined,
    warnings: [],
    children: roots,
  };
}

module.exports = { buildSqlitePlan, PLAN_COLS };
