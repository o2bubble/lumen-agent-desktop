// ── 单表结构装配（纯逻辑，零依赖）──
//
// spec `.scratch/dbx-structure/spec.md`「单表结构」。输入是 ER 图那三条批量 SQL
// 的行数组（单表过滤后），下游按下标读，列序契约见 er-graph.cjs 顶部 / er-sql.cjs：
//   columns: [table_name, column_name, column_type, is_nullable, column_key, pk, schema, default]
//   fks:     [table_name, column_name, ref_schema, ref_table, ref_column, constraint_name, ordinal]
//   indexes: [table_name, index_name, non_unique, column_name, seq]
//
// 输出是面板展开区的视图模型（列 / 索引 / 外键三段）。
//
// 三条容易写错、这里刻意守住的性质：
//   1. 复合主键：每一列都标 pk（行里 pk 序号 > 0），不是只标第一列
//   2. 复合唯一索引 (a,b)：整组唯一，**单独的 a 不唯一** —— 列级 unique 只来自单列
//      唯一索引；索引列表里照常把整组列列出来
//   3. 复合外键：按约束名成组，列按 ordinal 排序后一起给出，**绝不拆成多条假外键**
//
// 行里带了 table_name，服务端虽已按表过滤，这里再兜一层 —— 过滤失效时静默混入
// 别的表是最难查的错误（列全对、但多出来几行）。

"use strict";

const { isNullable } = require("./er-graph.cjs");

// 与 er-sql.cjs / er-graph.cjs 同一份下标表。改一处必须同步改另两处。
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

// 码点序比较（与 er-graph 一致：跨机器结果可复现，不用 localeCompare）
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// 主键判定沿用 er-graph：COLUMN_KEY='PRI' 或 pk 序号 > 0
function isPkColumn(row) {
  if (str(row[COLS.key]) === PK_PRI) return true;
  const pkSeq = row[COLS.pk];
  return pkSeq !== undefined && pkSeq !== null && Number(pkSeq) > 0;
}

// non_unique 解析与 er-graph 同规则（数字 / 布尔 / "1"|"true" → 非唯一）。
// 这里不导出它的私有实现，照着同一判据读，避免把 1/0 读反。
function isNonUniqueValue(v) {
  if (typeof v === "number") return v !== 0;
  if (typeof v === "boolean") return v;
  const s = str(v).trim().toLowerCase();
  return s === "1" || s === "true";
}

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * @param {{ columnRows?: any[], indexRows?: any[], fkRows?: any[], table: string }} input
 * @returns {{ columns: Array, indexes: Array, foreignKeys: Array }}
 */
function buildTableDetail({ columnRows = [], indexRows = [], fkRows = [], table } = {}) {
  const wanted = str(table);

  // ── 列 ──
  // 保持行到来的顺序（SQL 已按 ORDINAL_POSITION 排好），
  // 面板应该按真实列序显示，不排序。
  //
  // 列级 unique：先收集「单列唯一索引」覆盖的列，复合唯一索引不算（见下）。
  const singleUniqueCols = new Set();
  const columns = [];
  for (const row of columnRows) {
    if (str(row[COLS.table]) !== wanted) continue;
    const name = str(row[COLS.column]);
    if (name === "") continue;
    const def = row[COLS.default];
    const c = {
      name,
      type: str(row[COLS.type]),
      nullable: isNullable(row),
      pk: isPkColumn(row),
      // 默认值：undefined 表示「没有默认值」，保留值为 null 的情形交给调用方显示
      default: def === undefined ? null : def,
    };
    columns.push(c);
  }

  // ── 索引 ──
  // 先按 (table, index_name) 分组，收集 (seq, column)，再按 seq 排。
  const idxGroups = new Map(); // index_name → { unique, rows: [{seq, col}] }
  for (const row of indexRows) {
    if (str(row[IDXS.table]) !== wanted) continue;
    const index = str(row[IDXS.index]);
    if (index === "") continue;
    let g = idxGroups.get(index);
    if (!g) {
      g = { unique: !isNonUniqueValue(row[IDXS.nonUnique]), rows: [] };
      idxGroups.set(index, g);
    }
    g.rows.push({ seq: toNum(row[IDXS.seq]), col: str(row[IDXS.column]) });
  }
  const indexes = [];
  for (const [name, g] of idxGroups) {
    g.rows.sort((a, b) => a.seq - b.seq);
    const cols = g.rows.map((r) => r.col);
    indexes.push({ name, unique: g.unique, columns: cols });
    // 只有「唯一且恰好一列」才让那一列变唯一。复合唯一 (a,b) 不让 a 变唯一。
    if (g.unique && cols.length === 1) singleUniqueCols.add(cols[0]);
  }
  indexes.sort((a, b) => cmp(a.name, b.name));
  for (const c of columns) {
    if (singleUniqueCols.has(c.name)) c.unique = true;
  }

  // ── 外键 ──
  // 按 (table, constraint_name) 成组，列按 ordinal 排 —— 复合外键是一组，不能拆。
  const fkGroups = new Map(); // constraint_name → { rows: [{ord, col, refTable, refColumn}] }
  for (const row of fkRows) {
    if (str(row[FKS.table]) !== wanted) continue;
    const constraint = str(row[FKS.constraint]);
    let g = fkGroups.get(constraint);
    if (!g) {
      g = { rows: [] };
      fkGroups.set(constraint, g);
    }
    g.rows.push({
      ord: toNum(row[FKS.ordinal]),
      col: str(row[FKS.column]),
      refTable: str(row[FKS.refTable]),
      refColumn: str(row[FKS.refColumn]),
    });
  }
  const foreignKeys = [];
  for (const [name, g] of fkGroups) {
    g.rows.sort((a, b) => a.ord - b.ord);
    const f = {
      name,
      columns: g.rows.map((r) => r.col),
      refTable: g.rows[0].refTable,
      refColumns: g.rows.map((r) => r.refColumn),
    };
    // 单列外键补上扁平的 column / refColumn，面板显示「本列 → 目标列」不必取 [0]。
    // 复合外键只给成组的 columns / refColumns（列表显示要一眼看出是一组）。
    if (g.rows.length === 1) {
      f.column = g.rows[0].col;
      f.refColumn = g.rows[0].refColumn;
    }
    foreignKeys.push(f);
  }
  foreignKeys.sort((a, b) => cmp(a.name, b.name) || cmp(a.columns.join("\u0000"), b.columns.join("\u0000")));

  return { columns, indexes, foreignKeys };
}

module.exports = { buildTableDetail };
