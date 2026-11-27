// ── 导出序列化：CSV / JSON / SQL（纯逻辑）──
//
// 运行: node --test lib/
//
// 输入统一是「整个结果集」：columns = [{ name, type }]，rows = 值数组的数组。
// 分页只影响面板展示，导出拿到的就是全量 rows，这层不感知分页。
//
// 三种格式对同一个值的处理故意不同：
//   - CSV 无类型 → null 输出空字段（写成 "null" 就成了字符串）；
//   - JSON 要**类型保真**，交给 JSON.stringify，不做任何 String()；
//   - SQL 复用 sql-escape 的转义，null → NULL。
// 转义规则只有 sql-escape 一份 —— 这里 require，不复制。

"use strict";

const { quoteIdent, sqlLiteral } = require("./sql-escape.cjs");

const CRLF = "\r\n";

// CSV 字段：含逗号 / 双引号 / CR / LF 才包引号，内部双引号翻倍。
// 加引号的条件宁宽勿窄 —— 判漏了列就会错位，且不报错。
const NEEDS_QUOTE_RE = /[",\r\n]/;

function csvField(value) {
  if (value === null || value === undefined) return "";
  const s = typeof value === "string" ? value : String(value);
  if (!NEEDS_QUOTE_RE.test(s)) return s;
  return '"' + s.replace(/"/g, '""') + '"';
}

function csvLine(cells) {
  return cells.map(csvField).join(",");
}

function toCsv(columns, rows) {
  const cols = Array.isArray(columns) ? columns : [];
  const data = Array.isArray(rows) ? rows : [];
  if (cols.length === 0) return "";
  const lines = [csvLine(cols.map((c) => c && c.name))];
  for (const row of data) {
    const cells = cols.map((_, i) => (Array.isArray(row) ? row[i] : undefined));
    lines.push(csvLine(cells));
  }
  return lines.join(CRLF);
}

// JSON.stringify 原样保留数字/布尔/null，且默认不转义非 ASCII（中文保持可读）。
// 无缩进：导出文件求小，可读性交给下游工具。
function toJson(columns, rows) {
  const cols = Array.isArray(columns) ? columns : [];
  const data = Array.isArray(rows) ? rows : [];
  if (cols.length === 0) return "[]";
  const out = data.map((row) => {
    const obj = {};
    cols.forEach((c, i) => {
      // 行比列短：该列视为不存在，不臆造 null（与 sort-filter 的缺值语义区分开，
      // 这里导出的是原始数据快照）。
      if (Array.isArray(row) && i < row.length) obj[c.name] = row[i];
    });
    return obj;
  });
  return JSON.stringify(out);
}

// 每条 INSERT 独占一行，以 ; 结尾，整体用 \n 连接（不用 CRLF：SQL 是给引擎的）。
function toSqlInsert({ table, dialect, columns, rows } = {}) {
  const cols = Array.isArray(columns) ? columns : [];
  const data = Array.isArray(rows) ? rows : [];
  if (cols.length === 0 || data.length === 0) return "";

  const tbl = quoteIdent(table, dialect);
  const colList = cols.map((c) => quoteIdent(c.name, dialect)).join(", ");
  const prefix = `INSERT INTO ${tbl} (${colList}) VALUES (`;

  return data
    .map((row, r) => {
      const values = cols.map((c, i) => {
        const v = Array.isArray(row) ? row[i] : undefined;
        try {
          return sqlLiteral(v, dialect);
        } catch (err) {
          throw new Error(`第 ${r + 1} 行列 ${c.name} 无法生成字面量：${err.message}`);
        }
      });
      return prefix + values.join(", ") + ");";
    })
    .join("\n");
}

module.exports = { toCsv, toJson, toSqlInsert };
