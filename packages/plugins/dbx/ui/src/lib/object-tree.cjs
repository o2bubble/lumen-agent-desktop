// ── 结构树的纯逻辑：分组、过滤、缓存键、视图模型（零依赖）──
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/*.test.mjs
//
// 输入形状来自服务端（票 02，见 server.cjs `buildObjectGroups` / `buildTableDetail`）：
//   /api/objects → { tables: { ok, items: [{name, kind:"table"|"view"}], error?, note? },
//                    routines: { ok, items: [{name, kind:"routine", objectType?, signature?}], error?, note? },
//                    triggers: { ok, items: [{name, kind:"trigger", table, timing?, event?}], error?, note? } }
//   /api/table-detail → { columns: [{name,type,nullable,pk,default}], indexes:[...], foreignKeys:[...] }
//
// 这一层只做「拿数据 → 该画什么」，不碰 DOM。

"use strict";

/** 左栏四个可见分组的顺序与标题（'表' 组内再按 table/view 拆成两块）。 */
const GROUP_ORDER = ["tables", "routines", "triggers"];

/** 展开缓存键：**必须**含连接 + 库 —— 只含表名时切库后同名表会读到上一个库的结构。 */
function tableKey(connectionId, database, table) {
  return `${connectionId || ""}\u0000${database || ""}\u0000${table || ""}`;
}

/**
 * 过滤：不区分大小写的子串。查询为空白时返回原数组的**副本**（调用方可能就地排序）。
 * 与 connection-tree 的 filterTables 同语义，但这里要按对象而非字符串过滤。
 */
function filterObjects(items, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return items.slice();
  return items.filter((o) => String(o?.name ?? "").toLowerCase().includes(q));
}

/**
 * 把 `/api/objects` 的分组整理成渲染用视图：
 *   表 / 视图  → 拆成两块（组标题按 kind 分，各带过滤后计数）
 *   过程与函数 / 触发器 → 各一块
 * 每组保留 ok / error / note —— 界面据此显示错误或「说明」，而不是空列表。
 */
function buildTreeView(groups, query) {
  const g = groups ?? {};
  const tables = g.tables ?? { ok: true, items: [] };
  const routines = g.routines ?? { ok: true, items: [] };
  const triggers = g.triggers ?? { ok: true, items: [] };

  const tableItems = Array.isArray(tables.items) ? tables.items : [];
  const views = tableItems.filter((o) => o?.kind === "view");
  const plain = tableItems.filter((o) => o?.kind !== "view");

  const section = (src, items, title) => ({
    title,
    ok: src.ok !== false,
    error: src.error,
    note: src.note,
    total: items.length,
    items: filterObjects(items, query),
  });

  return {
    table: section(tables, plain, "表"),
    view: section(tables, views, "视图"),
    routines: section(routines, Array.isArray(routines.items) ? routines.items : [], "过程与函数"),
    triggers: section(triggers, Array.isArray(triggers.items) ? triggers.items : [], "触发器"),
  };
}

/** 分组标题：`表 · N`；N 是过滤后的条数。 */
function sectionTitle(section) {
  return `${section.title} · ${section.items.length}`;
}

/**
 * 列一行右侧的标记（PK / 唯一 / NOT NULL）。
 * PK 是主键列；unique 来自单列唯一索引（服务端已按规范只给单列唯一）。
 */
function columnBadges(col) {
  const out = [];
  if (col?.pk) out.push("PK");
  if (col?.unique) out.push("UQ");
  if (col?.nullable === false) out.push("NOT NULL");
  return out;
}

/** 默认值展示文本：undefined/null 不显示；字符串原样（服务端给的是 SQL 字面量或裸值）。 */
function defaultValueText(col) {
  const v = col?.default;
  if (v === undefined || v === null || v === "") return null;
  return String(v);
}

/**
 * 外键展示：单列给扁平字段（服务端补过），复合按 ordinal 成组。
 * 返回 `{ from: "a, b", to: "refTable.x, refTable.y" }`。
 */
function fkPairText(fk) {
  const from = Array.isArray(fk?.columns) && fk.columns.length ? fk.columns : fk?.column ? [fk.column] : [];
  const toCols =
    Array.isArray(fk?.refColumns) && fk.refColumns.length ? fk.refColumns : fk?.refColumn ? [fk.refColumn] : [];
  const table = String(fk?.refTable ?? "");
  return {
    from: from.join(", "),
    to: toCols.map((c) => (table ? `${table}.${c}` : String(c))).join(", "),
  };
}

/** 触发器副标题：`on 表名 · BEFORE INSERT`（引擎没给的位留空、不补假话）。 */
function triggerMeta(t) {
  const parts = [];
  if (t?.table) parts.push(`on ${t.table}`);
  const when = [t?.timing, t?.event].filter(Boolean).join(" ");
  if (when) parts.push(when);
  return parts.join(" · ");
}

/** 例程副标题：`SQL FUNCTION` 之类 + 签名。 */
function routineMeta(r) {
  const parts = [];
  if (r?.objectType) parts.push(r.objectType);
  if (r?.signature) parts.push(r.signature);
  return parts.join(" ");
}

/** 点对象 → 源码弹窗要的 kind 映射（视图也走 /api/object-source 的 kind=view）。 */
function sourceKindOf(item) {
  if (item?.kind === "view") return "view";
  if (item?.kind === "routine") return "routine";
  if (item?.kind === "trigger") return "trigger";
  return "table";
}

module.exports = {
  GROUP_ORDER,
  tableKey,
  filterObjects,
  buildTreeView,
  sectionTitle,
  columnBadges,
  defaultValueText,
  fkPairText,
  triggerMeta,
  routineMeta,
  sourceKindOf,
};
