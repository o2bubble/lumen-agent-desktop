// ── ER 图装配（纯逻辑，零依赖）──
//
// 输入是三条批量 SQL 的行数组。列顺序契约见 er-sql.cjs（ticket 01），
// 改那边的列顺序要同步改这里：
//   columns: [table_name, column_name, column_type, is_nullable, column_key, pk, schema, default]
//   fks:     [table_name, column_name, ref_schema, ref_table, ref_column, constraint_name, ordinal]
//   indexes: [table_name, index_name, non_unique, column_name, seq]
// 后三位（pk / schema / default）历史上是可选追加位：老形状的短行读出来是
// undefined，按空串/null 处理，不影响前 5 列。
//
// 规则照搬引擎 dbx-core/src/data/docs/relations.rs（spec D1c 三条）：
//  1. 基数：外键列唯一（单列主键 / 单列唯一索引）→ 1:1，否则 N:1
//     复合唯一索引 (a,b) 不让 a 变唯一；复合主键同理只让「组合」唯一
//  2. ref_schema 权威：给了 schema 就只在那找；找不到 → 丢边，绝不回退
//  3. 未限定 schema 且多处同名 → 丢边，不猜
// 另有：边按 (table_name, constraint_name) 分组，复合外键多行合成一条边；
// 悬空边（目标表没有列定义）丢弃并计入 skippedTables。

"use strict";

const COLS = { table: 0, column: 1, type: 2, nullable: 3, key: 4, pk: 5, schema: 6, default: 7 };
const FKS = {
  table: 0,
  column: 1,
  refSchema: 2,
  refTable: 3,
  refColumn: 4,
  constraint: 5,
  ordinal: 6,
};
const IDXS = { table: 0, index: 1, nonUnique: 2, column: 3, seq: 4 };

const PK_PRI = "PRI";

function str(v) {
  return v === null || v === undefined ? "" : String(v);
}

// 码点序比较（不用 localeCompare：跨机器结果必须一致，可复现）
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPkColumn(row) {
  if (str(row[COLS.key]) === PK_PRI) return true;
  const pkSeq = row[COLS.pk];
  return pkSeq !== undefined && pkSeq !== null && Number(pkSeq) > 0;
}

function isNullable(row) {
  const v = row[COLS.nullable];
  if (typeof v === "boolean") return v;
  const s = str(v).trim().toLowerCase();
  if (s === "no" || s === "n" || s === "false" || s === "0") return false;
  return true; // 其它（yes / '' / null）按可空处理
}

function isNonUnique(row) {
  const v = row[IDXS.nonUnique];
  if (typeof v === "number") return v !== 0;
  if (typeof v === "boolean") return v;
  const s = str(v).trim().toLowerCase();
  return s === "1" || s === "true";
}

// (schema, name) 复合键，schema 缺省为空串
function qualKey(schema, name) {
  return `${schema}\u0000${name}`;
}

function buildGraph({ columnRows = [], fkRows = [], indexRows = [] } = {}) {
  // ── 1. 列行 → 表 ──────────────────────────────────────────────
  // 表按 (schema, name) 建；列行没有 schema 位时 schema 为空，
  // 不同 schema 的同名表只有在列行带了 schema 时才区分得开。
  const tables = new Map(); // qualKey → 表对象
  for (const row of columnRows) {
    const name = str(row[COLS.table]);
    if (name === "") continue;
    const schema = str(row[COLS.schema]);
    const key = qualKey(schema, name);
    let t = tables.get(key);
    if (!t) {
      t = { name, schema, columns: [], pkCols: [], uniqCols: new Set() };
      tables.set(key, t);
    }
    const colName = str(row[COLS.column]);
    const pk = isPkColumn(row);
    t.columns.push({
      name: colName,
      type: str(row[COLS.type]),
      nullable: isNullable(row),
      pk,
    });
    if (pk) t.pkCols.push(colName);
  }

  // ── 2. 唯一索引 → 唯一列 ──────────────────────────────────────
  // 先按 (table, index_name) 分组，只有该索引恰好覆盖一列时才算「单列唯一」。
  // 复合唯一索引 (a,b) 不让 a 变唯一 —— 这是最容易写错的一条。
  const idxGroups = new Map();
  for (const row of indexRows) {
    const table = str(row[IDXS.table]);
    const index = str(row[IDXS.index]);
    const key = `${table}\u0000${index}`;
    let g = idxGroups.get(key);
    if (!g) {
      g = { unique: !isNonUnique(row), cols: [] };
      idxGroups.set(key, g);
    }
    g.cols.push(str(row[IDXS.column]));
  }
  // 索引行没有 schema 位；应用到同名表里唯一的那张，若有歧义就不应用
  const tablesByName = new Map();
  for (const t of tables.values()) {
    const list = tablesByName.get(t.name) || [];
    list.push(t);
    tablesByName.set(t.name, list);
  }
  for (const [key, g] of idxGroups) {
    if (!g.unique || g.cols.length !== 1) continue;
    const tableName = key.slice(0, key.indexOf("\u0000"));
    const targets = tablesByName.get(tableName) || [];
    if (targets.length !== 1) continue;
    targets[0].uniqCols.add(g.cols[0]);
  }

  // ── 3. 外键按 (table_name, constraint_name) 分组 ─────────────
  const fkGroups = new Map();
  for (const row of fkRows) {
    const table = str(row[FKS.table]);
    const constraint = str(row[FKS.constraint]);
    const key = `${table}\u0000${constraint}`;
    let g = fkGroups.get(key);
    if (!g) {
      g = { table, constraint, rows: [] };
      fkGroups.set(key, g);
    }
    g.rows.push(row);
  }

  // ── 4. 逐组成边 ─────────────────────────────────────────────
  const edges = [];
  const skipped = new Set(); // 被丢弃的边涉及的（源或目标表名），去重计数

  const resolveSource = (tableName) => {
    const list = tablesByName.get(tableName) || [];
    return list.length === 1 ? list[0] : null; // 源表也必须无歧义
  };

  for (const g of fkGroups.values()) {
    g.rows.sort((a, b) => Number(a[FKS.ordinal] || 0) - Number(b[FKS.ordinal] || 0));
    const first = g.rows[0];
    const fromColumn = str(first[FKS.column]);
    const refSchema = str(first[FKS.refSchema]);
    const refTableName = str(first[FKS.refTable]);
    const toColumn = str(first[FKS.refColumn]);

    const source = resolveSource(g.table);
    if (!source) {
      skipped.add(g.table);
      continue;
    }

    const targets = tablesByName.get(refTableName) || [];
    let target = null;
    if (refSchema !== "") {
      // ref_schema 权威：只在该 schema 找；找不到 → 丢边，绝不回退
      target = targets.find((t) => t.schema === refSchema) || null;
    } else {
      // 未限定 schema：只有恰好一处同名才认，多处 → 丢边
      if (targets.length === 1) target = targets[0];
    }
    if (!target) {
      skipped.add(refTableName);
      continue;
    }

    // 单列主键、或单列唯一索引覆盖 → 1:1；复合主键 / 复合唯一索引不算
    const unique =
      (source.pkCols.length === 1 && source.pkCols[0] === fromColumn) ||
      source.uniqCols.has(fromColumn);

    const edge = {
      from: { table: source.name, column: fromColumn },
      to: { table: target.name, column: toColumn },
      cardinality: unique ? "1:1" : "N:1",
    };
    if (target.schema !== "") edge.to.schema = target.schema;
    if (g.constraint !== "") edge.name = g.constraint;
    edges.push(edge);
  }

  // ── 5. 输出（排序一律码点序）────────────────────────────────
  const outTables = [...tables.values()]
    .map((t) => {
      const o = { name: t.name };
      if (t.schema !== "") o.schema = t.schema;
      o.columns = t.columns.slice().sort((a, b) => cmp(a.name, b.name));
      return o;
    })
    .sort((a, b) => cmp(a.schema || "", b.schema || "") || cmp(a.name, b.name));

  edges.sort(
    (a, b) =>
      cmp(a.from.table, b.from.table) ||
      cmp(a.from.column, b.from.column) ||
      cmp(a.to.table, b.to.table) ||
      cmp(a.to.column, b.to.column) ||
      cmp(a.name || "", b.name || ""),
  );

  return { tables: outTables, edges, skippedTables: skipped.size };
}

// 导出给 lib/schema-diff.cjs：可空性/唯一性只允许有一套解析规则，两处各写一份必然漂移。
module.exports = { buildGraph, isNullable, isNonUnique };
