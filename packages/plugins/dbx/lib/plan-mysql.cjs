// ── MySQL 执行计划解析（纯逻辑，零依赖）──
//
// 输入是 `EXPLAIN FORMAT=JSON <sql>` 的原始字符串，或已解析的对象；
// 输出是 spec D1 的统一 PlanNode 树：{ root: PlanNode | null, note?: string }。
//
// 实测到的四种 query_block 形态（spec「技术前提」）：
//   table               单表 { table_name, access_type, key, rows_examined_per_scan, filtered }
//   nested_loop[]       JOIN：数组，每项包一个 table（也可能再嵌套）
//   grouping_operation  GROUP BY / ORDER BY：包着 nested_loop，
//                       带 using_temporary_table / using_filesort
//   message             优化器旁路：只有一句人话
//
// 三条最容易写错的规则：
//  1. grouping_operation / ordering_operation 本身不产生节点 —— 它们只是把
//     using_temporary_table / using_filesort 提到包住的那层节点上
//     （实测这两个标志在这层，不在 table 上）。
//     内部只有一个节点 → 挂它；多个 → 包一个以键名作 label 的操作节点。
//  2. 未知键透传：能递归就递归，认不出就生成占位节点，键名收进 note；
//     绝不因为遇到没见过的键就返回 root: null。
//  3. 警告只做 D2 的三条：full-scan（access_type === 'ALL'）/ filesort / temp-table。
//
// 内部：parseLayer 解析「一层」结构（query_block 内容或 nested_loop 的一项），
// 无法识别的键名收进 ctx.unknown，最终拼进 note。

"use strict";

// 元信息键：不进树、不算未知
const META_KEYS = new Set([
  "select_id",
  "query_block",
  "cost_info",
  "message",
  "query_cost",
  "using_temporary_table",
  "using_filesort",
  "dependent",
  "cacheable",
  "query_specifications",
]);

// 产生「以键名作 label」的容器节点
const CONTAINER_KEYS = new Set([
  "union_result",
  "duplicates_removal",
  "materialized_from_subquery",
  "attached_subqueries",
  "first_match",
]);

// 子查询容器：children 来自里面的 query_block
const SUBQUERY_KEYS = new Set(["materialized_from_subquery", "attached_subqueries", "first_match"]);

// 「包皮」键：把临时表/文件排序标志提到外层，本身不产生节点
const OPERATION_KEYS = new Set(["grouping_operation", "ordering_operation"]);

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function toNumber(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function flagsOf(obj) {
  const flags = [];
  if (obj.using_temporary_table === true) flags.push("temp-table");
  if (obj.using_filesort === true) flags.push("filesort");
  return flags;
}

function applyFlags(node, flags) {
  for (const f of flags) if (!node.warnings.includes(f)) node.warnings.push(f);
}

function makeNode(id, label) {
  return { id, label, warnings: [], children: [] };
}

// ── table ────────────────────────────────────────────────────────
function tableNode(t, ctx, idPrefix) {
  const name = t.table_name != null ? String(t.table_name) : "(unnamed)";
  const node = makeNode(`${idPrefix}${name}`, name);

  const parts = [];
  if (t.access_type != null) parts.push(`[${t.access_type}]`);
  if (t.key != null) parts.push(`key=${t.key}`);
  if (t.filtered != null) parts.push(`filtered=${t.filtered}%`);
  if (parts.length > 0) node.detail = parts.join(" ");

  const rows = toNumber(t.rows_examined_per_scan);
  if (rows !== undefined) node.rows = rows;

  if (t.access_type != null) {
    node.accessType = String(t.access_type);
    if (t.access_type === "ALL") node.warnings.push("full-scan");
  }

  // 子查询（materialized_from_subquery / attached_subqueries / first_match）
  for (const key of SUBQUERY_KEYS) {
    if (!(key in t)) continue;
    const sub = containerNode(key, t[key], ctx, `${node.id} > `);
    if (sub.children.length > 0) node.children.push(sub);
  }
  return node;
}

// ── 容器 ─────────────────────────────────────────────────────────
// 从容器值里找出内层结构，返回 [{ obj, prefix }]；obj 是 query_block 内容
// 或一段结构对象。
function innerLayers(v) {
  const out = [];
  const visit = (item, prefix) => {
    if (!isPlainObject(item)) return;
    if (Array.isArray(item.query_specifications)) {
      item.query_specifications.forEach((spec, i) => visit(spec, `${prefix}spec[${i}] > `));
      return;
    }
    if (isPlainObject(item.query_block)) {
      out.push({ obj: item.query_block, prefix });
      return;
    }
    out.push({ obj: item, prefix });
  };
  if (Array.isArray(v)) v.forEach((item, i) => visit(item, `[${i}] > `));
  else visit(v, "");
  return out;
}

function containerNode(key, v, ctx, idPrefix) {
  const node = makeNode(`${idPrefix}${key}`, key);
  for (const layer of innerLayers(v)) {
    node.children.push(...parseLayer(layer.obj, ctx, `${node.id} > ${layer.prefix}`));
  }
  if (node.children.length === 0) {
    node.detail = "(未识别的执行计划节点)";
    ctx.unknown.push(key);
  }
  return node;
}

// ── 未知键 ───────────────────────────────────────────────────────
// 能递归就递归（把里面的子树并入本层）；认不出就生成占位节点。
// 无论哪种，键名都收进 note。标量未知键也生成占位节点（label=键名，
// detail=值的字符串，截断到 80 字符）—— 否则键名进了 note、值却被丢掉。
function unknownNodes(key, v, ctx, idPrefix) {
  ctx.unknown.push(key);
  if (isPlainObject(v)) {
    const nodes = parseLayer(v, ctx, idPrefix);
    if (nodes.length > 0) return nodes;
  } else if (Array.isArray(v)) {
    const nodes = [];
    v.forEach((item, i) => {
      if (!isPlainObject(item)) return;
      nodes.push(...parseLayer(item, ctx, `${idPrefix}[${i}] > `));
    });
    if (nodes.length > 0) return nodes;
  }
  const ph = makeNode(`${idPrefix}${key}`, key);
  // 标量：把值也带上（截断），别让用户只看到键名不知道它是什么
  ph.detail =
    isPlainObject(v) || Array.isArray(v)
      ? "(未识别的执行计划节点)"
      : String(v).slice(0, 80);
  return [ph];
}

// ── 一层 ─────────────────────────────────────────────────────────
// 返回本层产出的节点列表。包皮（grouping_operation 等）在入口处把标志
// 挂到本层根节点上（handleOperations / 入口的多节点分支）。
function parseLayer(obj, ctx, idPrefix) {
  const nodes = [];
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (META_KEYS.has(k)) continue;
    if (OPERATION_KEYS.has(k)) {
      if (!isPlainObject(v)) continue;
      nodes.push(handleOperation(k, v, ctx, idPrefix));
      continue;
    }
    if (k === "table") {
      if (!isPlainObject(v)) continue;
      nodes.push(tableNode(v, ctx, idPrefix));
      continue;
    }
    if (k === "nested_loop") {
      if (!Array.isArray(v)) continue;
      v.forEach((item, i) => {
        if (!isPlainObject(item)) return;
        nodes.push(...parseLayer(item, ctx, `${idPrefix}[${i}] > `));
      });
      continue;
    }
    if (CONTAINER_KEYS.has(k)) {
      if (!isPlainObject(v) && !Array.isArray(v)) continue;
      nodes.push(containerNode(k, v, ctx, idPrefix));
      continue;
    }
    nodes.push(...unknownNodes(k, v, ctx, `${idPrefix}${k} > `));
  }
  return nodes;
}

// 「包住一层」的操作节点（文件头规则 1）：
//   不产生自身的节点，而是把内部节点收成一层，标志挂到这一层的根上：
//   内部只有一个节点 → 挂它；多个 → 包一个以键名作 label 的操作节点。
function handleOperation(key, v, ctx, idPrefix) {
  const inner = parseLayer(v, ctx, idPrefix);
  const flags = flagsOf(v);
  if (flags.length === 0) {
    if (inner.length === 1) return inner[0];
    if (inner.length === 0) {
      // 空的包皮：占位，让用户知道这里解析不全
      const ph = makeNode(`${idPrefix}${key}`, key);
      ph.detail = "(未识别的执行计划节点)";
      ctx.unknown.push(key);
      return ph;
    }
    const wrapper = makeNode(`${idPrefix}${key}`, key);
    wrapper.children = inner;
    return wrapper;
  }
  if (inner.length === 1) {
    applyFlags(inner[0], flags);
    return inner[0];
  }
  const node = makeNode(`${idPrefix}${key}`, key);
  node.children = inner;
  applyFlags(node, flags);
  return node;
}

// ── 入口 ─────────────────────────────────────────────────────────
function buildMysqlPlan(input) {
  let json = input;
  if (typeof input === "string") {
    try {
      json = JSON.parse(input);
    } catch {
      return { root: null, note: "无法解析 EXPLAIN JSON" };
    }
  }
  if (!isPlainObject(json)) {
    return { root: null, note: "无法识别的执行计划格式" };
  }

  const qb = json.query_block;
  if (!isPlainObject(qb)) {
    if (typeof json.message === "string") return { root: null, note: json.message };
    return { root: null, note: "无法识别的执行计划格式" };
  }
  if (typeof qb.message === "string") {
    return { root: null, note: qb.message };
  }

  const ctx = { unknown: [] };
  const nodes = parseLayer(qb, ctx, "qb1 > ");
  const seen = [...new Set(ctx.unknown)];
  const note = seen.length > 0 ? `未识别的节点: ${seen.join(", ")}` : undefined;

  if (nodes.length === 0) {
    return { root: null, note: note || "无法识别的执行计划格式" };
  }

  let root;
  if (nodes.length === 1) {
    root = nodes[0];
  } else {
    // 多个并列节点（nested_loop 等）包成一个 query_block 根
    root = makeNode("qb1", "query_block");
    root.children = nodes;
  }
  return note ? { root, note } : { root };
}

module.exports = { buildMysqlPlan };
