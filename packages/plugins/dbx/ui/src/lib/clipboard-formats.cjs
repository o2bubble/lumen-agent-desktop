// ── 复制格式（纯逻辑）──
//
// 把选中行/单元格变成各种可粘贴的文本。与导出的区别：这个是**前端直接生成**
// （当前页/选中行的小数据），导出走服务端取全量。
//
// SQL 类格式复用**服务端那份** sql-escape —— 转义规则只能有一处，
// 否则"复制出来的 SQL 能跑、导出的跑不了"这类漂移迟早出现。
// 跨目录 require 由 Vite 打包进来（同一份源码，不会产生副本）。

"use strict";

// ui/src/lib → ui/src → ui → dbx → lib（三层上去）
const { quoteIdent, sqlLiteral, dialectOf } = require("../../../lib/sql-escape.cjs");

/** CSV 字段：含分隔符/引号/换行时用双引号包裹，内部引号翻倍。 */
function csvField(v) {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** 单行 → CSV。 */
function rowToCsv(row) {
  return row.map(csvField).join(",");
}

/** 多行 + 表头 → CSV 文本。行分隔用 CRLF（Excel 最兼容）。 */
function toCsv(columns, rows) {
  const head = columns.map((c) => csvField(c.name)).join(",");
  return [head, ...rows.map(rowToCsv)].join("\r\n");
}

/** 单值复制：**不加任何引号**，就是原文（粘到别处应该原样）。 */
function toPlainValue(v) {
  if (v === null || v === undefined) return "";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/** 单行 → JSON 对象（类型保真：数字仍是数字）。 */
function rowToObject(columns, row) {
  const out = {};
  columns.forEach((c, i) => {
    out[c.name] = row[i];
  });
  return out;
}

/** 多行 → JSON 数组。 */
function toJson(columns, rows) {
  return JSON.stringify(rows.map((r) => rowToObject(columns, r)), null, 2);
}

/** Markdown 单元格：null/undefined 空串，`|` 转义，换行压成 `<br>`（否则表格会被撑破）。 */
function mdCell(v) {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return s.replace(/\|/g, "\\|").replace(/\r\n|\n|\r/g, "<br>");
}

/** 多行 → Markdown 表格。空列没有表头可写，返回空串。 */
function toMarkdown(columns, rows) {
  if (!columns.length) return "";
  const line = (cells) => "| " + cells.join(" | ") + " |";
  const head = line(columns.map((c) => mdCell(c.name)));
  const sep = line(columns.map(() => "---"));
  return [head, sep, ...rows.map((r) => line(r.map(mdCell)))].join("\n");
}

/** 单行 → `(v1, v2)`，用于拼 SQL 值列表。 */
function valuesTuple(row, dialect) {
  return "(" + row.map((v) => sqlLiteral(v, dialect)).join(", ") + ")";
}

/** 多行 → 一条多值 INSERT（比多条单值 INSERT 少写几遍表名）。 */
function toSqlInsert({ table, dialect, columns, rows }) {
  if (!rows.length) return "";
  const tbl = quoteIdent(table, dialect);
  const cols = columns.map((c) => quoteIdent(c.name, dialect)).join(", ");
  if (rows.length === 1) {
    return `INSERT INTO ${tbl} (${cols}) VALUES ${valuesTuple(rows[0], dialect)};`;
  }
  return (
    `INSERT INTO ${tbl} (${cols}) VALUES\n` +
    rows.map((r) => "  " + valuesTuple(r, dialect)).join(",\n") +
    ";"
  );
}

/** 主键列索引；缺失时抛错（不是降级成"改所有行"）。 */
function pkIndexes(pkCols, columns, what) {
  if (!pkCols || pkCols.length === 0) {
    throw new Error(`没有主键，无法生成 ${what}（不知道该改哪一行）`);
  }
  return pkCols.map((name) => {
    const i = columns.findIndex((c) => c.name === name);
    if (i < 0) throw new Error(`主键列「${name}」不在结果里`);
    return i;
  });
}

/**
 * 多行 → UPDATE 语句。
 *
 * **必须有主键**：没有主键就不知道改哪一行。调用方在没有主键时应禁用该项，
 * 这里再拦一次防误用。
 */
function toSqlUpdate({ table, dialect, pkCols, columns, rows }) {
  const pkIdx = pkIndexes(pkCols, columns, "UPDATE");
  const tbl = quoteIdent(table, dialect);

  return rows
    .map((row) => {
      const sets = columns
        .map((c, i) => ({ c, i }))
        .filter(({ i }) => !pkIdx.includes(i))
        .map(({ c, i }) => `${quoteIdent(c.name, dialect)} = ${sqlLiteral(row[i], dialect)}`)
        .join(", ");
      if (!sets) return "";
      const where = pkIdx
        .map((i) => `${quoteIdent(columns[i].name, dialect)} = ${sqlLiteral(row[i], dialect)}`)
        .join(" AND ");
      return `UPDATE ${tbl} SET ${sets} WHERE ${where};`;
    })
    .filter(Boolean)
    .join("\n");
}

/** 多行 → WHERE 条件（多行之间用 OR）。不含 `WHERE` 关键字。 */
function toSqlWhere({ dialect, pkCols, columns, rows }) {
  const pkIdx = pkIndexes(pkCols, columns, "WHERE");
  return rows
    .map(
      (row) =>
        "(" +
        pkIdx
          .map((i) => `${quoteIdent(columns[i].name, dialect)} = ${sqlLiteral(row[i], dialect)}`)
          .join(" AND ") +
        ")",
    )
    .join("\nOR ");
}

/**
 * 以 `IN` 形式生成主键条件：`"id" IN (1, 2, 3)`。
 * 复合主键退化成 OR 形式（IN 表达不了多列组合）。
 */
function toSqlIn({ dialect, pkCols, columns, rows }) {
  const pkIdx = pkIndexes(pkCols, columns, "IN");
  if (pkIdx.length > 1) return toSqlWhere({ dialect, pkCols, columns, rows });
  const i = pkIdx[0];
  const vals = rows.map((r) => sqlLiteral(r[i], dialect)).join(", ");
  return `${quoteIdent(columns[i].name, dialect)} IN (${vals})`;
}

module.exports = {
  csvField,
  toCsv,
  toPlainValue,
  toJson,
  toMarkdown,
  toSqlInsert,
  toSqlUpdate,
  toSqlWhere,
  toSqlIn,
  dialectOf,
};
