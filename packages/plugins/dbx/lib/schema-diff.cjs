// ── 结构对比（纯逻辑，零依赖；只复用 er-graph 的两个值解析器）──
//
// 输入是三组批量 SQL 的行数组（列经 / 外键 / 索引，列位契约见 er-sql.cjs），
// 输出是 spec D2 的差异结构。不碰引擎、不打 IO —— 端点负责取数与校验。
//
// ## 三条规定（出错了不会报错，只会给出误导性的差异）
//
// 1. **表/列/索引/外键都按名字精确配对**（不做大小写归一）。名字就是用户要看的
//    东西；归一反而会隐藏真实差异。
// 2. **有差异的表给全量合并列表**（含 same 行），相同表只给名字与列数。
//    详情面板要有上下文，否则用户看不出「这一列挂在谁旁边」。
// 3. **比较项只有 spec D5 列的那些**：列 type/nullable/pk/default、索引
//    unique/columns、外键 columns/target。列顺序、注释、字符集一律不比 ——
//    它们几乎总是不同，会把真正的结构差异淹没。
//
// ## 类型比较不做归一
//
// `int(11)` vs `int`、`tinyint(1)` vs `bool` 看着像噪声，但归一需要语义知识
// （zerofill、BOOL 别名、DOUBLE(M,D) 的取整）。归一错了是**漏报**，宁可多报。
// 只做 trim + 小写。

"use strict";

const { isNullable, isNonUnique } = require("./er-graph.cjs");

const COLS = { table: 0, column: 1, type: 2, nullable: 3, key: 4, pk: 5, schema: 6, default: 7 };
const FKS = { table: 0, column: 1, refSchema: 2, refTable: 3, refColumn: 4, constraint: 5, ordinal: 6 };
const IDXS = { table: 0, index: 1, nonUnique: 2, column: 3, seq: 4 };

const PK_PRI = "PRI";
const SEP = "\u0000";
const EMPTY_MAP = new Map();

function str(v) {
  return v === null || v === undefined ? "" : String(v);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// 码点序（不用 localeCompare：跨机器结果必须一致）
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameList(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function normType(v) {
  return str(v).trim().toLowerCase();
}

/** 默认值：null 单独成一类；其余按字符串比（引擎返回 0 与 "0" 都算 "0"）。 */
function normDefault(v) {
  return v === null || v === undefined ? null : String(v);
}

function isPk(row) {
  return str(row[COLS.key]) === PK_PRI || num(row[COLS.pk]) > 0;
}

function normDb(v) {
  return v === null || v === undefined ? "" : String(v);
}

// ── 一侧：行数组 → 以表为单位的索引 ────────────────────────────────
//
// 列是基准：没有列定义的表不进结果（索引/外键行为孤儿的直接忽略，与 ER 图
// 「悬空边丢掉」同一原则）。Map 的插入序 = SQL 的 ORDINAL_POSITION/seq 顺序，
// 合并列表靠它保持「表定义里的列序」。
//
// `database` 用来**归一「引用本库」**：同一份 DDL 灌进两个库，外键的
// REFERENCED_TABLE_SCHEMA 天然一个是 dl_web_design、一个是 dl_web_design_test
// —— 直接比会把每一条外键都报成「目标变了」（2026-11-30 真机：114/114 全假差异）。
// 指向**第三方 schema** 的外键仍然保留原名比较，不能把跨库引用也抹平。
function buildSide({ columnRows = [], fkRows = [], indexRows = [], database = null } = {}) {
  const selfSchema = str(database).toLowerCase();
  const tables = new Map();

  for (const row of columnRows) {
    const tableName = str(row[COLS.table]);
    const columnName = str(row[COLS.column]);
    if (tableName === "" || columnName === "") continue;
    let t = tables.get(tableName);
    if (!t) {
      t = { name: tableName, columns: new Map(), indexes: new Map(), fks: new Map() };
      tables.set(tableName, t);
    }
    t.columns.set(columnName, {
      name: columnName,
      type: str(row[COLS.type]),
      nullable: isNullable(row),
      pk: isPk(row),
      default: normDefault(row[COLS.default]),
    });
  }

  // 索引：(table, index_name) 一组，多行（复合索引）按 seq 拼列
  const idxGroups = new Map();
  for (const row of indexRows) {
    const tableName = str(row[IDXS.table]);
    const indexName = str(row[IDXS.index]);
    if (tableName === "" || indexName === "") continue;
    const key = tableName + SEP + indexName;
    let g = idxGroups.get(key);
    if (!g) {
      // isNonUnique 收的是**行**（内部按 er-graph 的 IDXS 下标读），不是单个值
      g = { table: tableName, name: indexName, unique: !isNonUnique(row), cols: [] };
      idxGroups.set(key, g);
    }
    g.cols.push([num(row[IDXS.seq]), str(row[IDXS.column])]);
  }
  for (const g of idxGroups.values()) {
    const t = tables.get(g.table);
    if (!t) continue;
    t.indexes.set(g.name, {
      name: g.name,
      unique: g.unique,
      columns: g.cols.slice().sort((a, b) => a[0] - b[0]).map((x) => x[1]),
    });
  }

  // 外键：(table, constraint_name) 一组，多行（复合外键）按 ordinal 拼列
  const fkGroups = new Map();
  for (const row of fkRows) {
    const tableName = str(row[FKS.table]);
    const constraint = str(row[FKS.constraint]);
    if (tableName === "" || constraint === "") continue;
    const key = tableName + SEP + constraint;
    let g = fkGroups.get(key);
    if (!g) {
      const rawSchema = str(row[FKS.refSchema]);
      g = {
        table: tableName,
        name: constraint,
        // 引用本库 → 空串（两侧库名不同时也必须判相等）；引用第三方 → 原样
        refSchema: selfSchema !== "" && rawSchema.toLowerCase() === selfSchema ? "" : rawSchema,
        refTable: str(row[FKS.refTable]),
        rows: [],
      };
      fkGroups.set(key, g);
    }
    g.rows.push([num(row[FKS.ordinal]), str(row[FKS.column]), str(row[FKS.refColumn])]);
  }
  for (const g of fkGroups.values()) {
    const t = tables.get(g.table);
    if (!t) continue;
    const rows = g.rows.slice().sort((a, b) => a[0] - b[0]);
    const fk = {
      name: g.name,
      columns: rows.map((r) => r[1]),
      refTable: g.refTable,
      refColumns: rows.map((r) => r[2]),
      refSchema: g.refSchema,
    };
    if (typeof fk.refSchema === "string" && fk.refSchema === "") delete fk.refSchema;
    t.fks.set(g.name, fk);
  }

  return { tables };
}

// ── 差异：三层共用同一套按键比对 ──────────────────────────────────
//
// leftMap 的插入序在前（同一张表里列按定义顺序），右侧独有的追加在后。
// `same` 行也返回 —— 详情面板要展示上下文。
function diffKeyed(leftMap, rightMap, fieldsOf, valueOf) {
  const items = [];
  const counts = { onlyLeft: 0, onlyRight: 0, changed: 0 };

  for (const [key, lv] of leftMap) {
    const rv = rightMap.get(key);
    if (rv === undefined) {
      counts.onlyLeft++;
      items.push({ name: key, status: "onlyLeft", left: valueOf(lv) });
      continue;
    }
    const fields = fieldsOf(lv, rv);
    if (fields.length === 0) {
      // 相同的行也带**左侧的值**：详情面板要展示整张表的形状，
      // 只有列名的话上下文等于没有（值是两侧一致的，给一份就够）。
      items.push({ name: key, status: "same", left: valueOf(lv) });
      continue;
    }
    counts.changed++;
    items.push({ name: key, status: "changed", fields, left: valueOf(lv), right: valueOf(rv) });
  }

  for (const [key, rv] of rightMap) {
    if (leftMap.has(key)) continue;
    counts.onlyRight++;
    items.push({ name: key, status: "onlyRight", right: valueOf(rv) });
  }

  return { items, counts };
}

function columnValue(c) {
  return { type: c.type, nullable: c.nullable, pk: c.pk, default: c.default };
}

function columnFields(l, r) {
  const out = [];
  if (normType(l.type) !== normType(r.type)) out.push("type");
  if (l.nullable !== r.nullable) out.push("nullable");
  if (l.pk !== r.pk) out.push("pk");
  if (l.default !== r.default) out.push("default");
  return out;
}

function indexValue(ix) {
  return { unique: ix.unique, columns: ix.columns.slice() };
}

function indexFields(l, r) {
  const out = [];
  if (l.unique !== r.unique) out.push("unique");
  if (!sameList(l.columns, r.columns)) out.push("columns");
  return out;
}

/** refSchema 为空串时 value 里不该出现它 —— 两个库都空时比较仍然是相等的。 */
function fkValue(fk) {
  const v = { columns: fk.columns.slice(), refTable: fk.refTable, refColumns: fk.refColumns.slice() };
  if (fk.refSchema) v.refSchema = fk.refSchema;
  return v;
}

function fkFields(l, r) {
  const out = [];
  if (!sameList(l.columns, r.columns)) out.push("columns");
  const sameTarget =
    l.refTable === r.refTable &&
    str(l.refSchema) === str(r.refSchema) &&
    sameList(l.refColumns, r.refColumns);
  if (!sameTarget) out.push("target");
  return out;
}

const EMPTY_TABLE_SIDE = { columns: EMPTY_MAP, indexes: EMPTY_MAP, fks: EMPTY_MAP };

// ── 对外 ──────────────────────────────────────────────────────────

/**
 * 两侧比对。
 *
 * `opts.indexes` / `opts.foreignKeys` 为 false 表示**这一类没取到**（查询失败）：
 * 此时不比较它、summary 里对应项给 null、表里也不带该数组。
 * **不能**用空数组代替 —— 「没取到」和「没有差异」在界面上必须能分开，
 * 否则用户会把一次失败当成「索引完全一致」。
 */
function diffSides(left, right, opts = {}) {
  const coverIndexes = opts.indexes !== false;
  const coverForeignKeys = opts.foreignKeys !== false;

  const names = [...new Set([...left.tables.keys(), ...right.tables.keys()])].sort(cmp);
  const zero = () => ({ onlyLeft: 0, onlyRight: 0, changed: 0 });
  const summary = {
    tables: { onlyLeft: 0, onlyRight: 0, changed: 0, same: 0 },
    columns: zero(),
    indexes: coverIndexes ? zero() : null,
    foreignKeys: coverForeignKeys ? zero() : null,
  };
  const tables = [];

  for (const name of names) {
    const l = left.tables.get(name);
    const r = right.tables.get(name);
    const columnCount = { left: l ? l.columns.size : null, right: r ? r.columns.size : null };

    const ls = l || EMPTY_TABLE_SIDE;
    const rs = r || EMPTY_TABLE_SIDE;

    const columns = diffKeyed(ls.columns, rs.columns, columnFields, columnValue);
    const indexes = coverIndexes ? diffKeyed(ls.indexes, rs.indexes, indexFields, indexValue) : null;
    const foreignKeys = coverForeignKeys ? diffKeyed(ls.fks, rs.fks, fkFields, fkValue) : null;

    const add = (target, d) => {
      target.onlyLeft += d.counts.onlyLeft;
      target.onlyRight += d.counts.onlyRight;
      target.changed += d.counts.changed;
    };
    add(summary.columns, columns);
    if (indexes) add(summary.indexes, indexes);
    if (foreignKeys) add(summary.foreignKeys, foreignKeys);

    const layerDiff =
      columns.counts.onlyLeft + columns.counts.onlyRight + columns.counts.changed +
      (indexes ? indexes.counts.onlyLeft + indexes.counts.onlyRight + indexes.counts.changed : 0) +
      (foreignKeys ? foreignKeys.counts.onlyLeft + foreignKeys.counts.onlyRight + foreignKeys.counts.changed : 0);

    const status = !l ? "onlyRight" : !r ? "onlyLeft" : layerDiff > 0 ? "changed" : "same";

    summary.tables[status]++;

    if (status === "same") {
      // 相同表只给三个字段：192 张表里大多数一致，给全量会把响应撑大一个量级
      tables.push({ name, status, columnCount });
    } else {
      tables.push({
        name,
        status,
        columnCount,
        columns: columns.items,
        ...(indexes ? { indexes: indexes.items } : {}),
        ...(foreignKeys ? { foreignKeys: foreignKeys.items } : {}),
      });
    }
  }

  return { summary, tables };
}

/**
 * 两侧能不能比（spec D1/D8）。纯函数，端点与测试共用同一套判据。
 * 输入是 `{ connectionId, database, dialect }`。
 */
function checkPair(left, right) {
  if (left.dialect !== right.dialect) {
    return {
      ok: false,
      error: `两侧数据库类型不同（${left.dialect} / ${right.dialect}），无法按同一套规则比较`,
    };
  }
  if (
    left.connectionId === right.connectionId &&
    // SQLite 的「库」是文件：同一个连接就是同一个库，库名（main/空）没有区分意义。
    // 列 SQL 也不按库名过滤，所以这里必须按连接判，否则同一文件会和自己比。
    (left.dialect === "sqlite" || normDb(left.database) === normDb(right.database))
  ) {
    return { ok: false, error: "左右两侧是同一个库，请为另一侧选择不同的库" };
  }
  return { ok: true };
}

module.exports = { buildSide, diffSides, checkPair };
