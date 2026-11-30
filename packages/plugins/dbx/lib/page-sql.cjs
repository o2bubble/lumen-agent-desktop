// ── 大表分页：包装 SQL / 过滤下推 / LIKE 转义（纯函数，零依赖）──
//
// 把「取全表的某一页」翻译成一条 SQL（spec P0 / D0）：
//
//   SELECT * FROM ( <userSql> ) AS dbx_page
//    [WHERE <过滤>] [ORDER BY <排序>] LIMIT <pageSize> OFFSET <page*pageSize>
//
// 三个硬约束（D0）：
//   1. 排序 / 过滤 / 分页由调用方**一起**下推 —— 这里只负责正确拼装每一部分；
//   2. 引擎没有 params，过滤值只能内联 → 一律走 lib/sql-escape.cjs 的
//      sqlLiteral / quoteIdent，本模块**不自己拼引号/标识符**；
//   3. LIKE 的 % _ \ 必须先转义 —— 不转义搜「50%」会匹配全部行，
//      结果被**静默放大**，没有任何报错。
//
// 「能不能被包装」不做 SQL 解析：isProbablySelect 只做粗筛藏入口，
// 真实判定交给数据库（包装失败就把原始错误显示给用户）。
//
// 不 import sort-filter.cjs：那个模块作用在已取回的行上，这里作用在数据库上，
// 是两件事；条件形状（column / op / value / dir）保持一致即可。

"use strict";

const { quoteIdent, sqlLiteral } = require("./sql-escape.cjs");

const SELECT_LEADING_RE = /^(select|with|show|describe|desc|explain)\b/i;

/**
 * 从 i 起若是一段注释，返回注释结束后的下标；否则返回 i。
 * 认识 `-- 行注释` 与 `/* 块注释 *\/` 两种。
 */
function skipCommentAt(sql, i) {
  if (sql[i] === "-" && sql[i + 1] === "-") {
    let j = i + 2;
    while (j < sql.length && sql[j] !== "\n") j++;
    return j;
  }
  if (sql[i] === "/" && sql[i + 1] === "*") {
    const end = sql.indexOf("*/", i + 2);
    return end === -1 ? sql.length : end + 2;
  }
  return i;
}

/**
 * 扫一遍 SQL，把字符分成「有效字符」与「注释字符」两类。
 *
 * 有效字符里再标出是否在字符串字面量内部（单引号 / 双引号 / 反引号）。
 * 引号内的分号不是语句分隔符；`''`、`""`、`` `` ``、`\'` 是转义。
 *
 * @returns {{ chars: {ch: string, index: number, inString: boolean}[], }
 *           每项记录原始下标，便于后续按区间重建}
 */
function scan(sql) {
  const chars = [];
  let inString = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inString) {
      if (ch === "\\" && i + 1 < sql.length) {
        // MySQL 风格反斜杠转义：`\'` 不结束字面量
        chars.push({ ch, index: i, inString: true });
        chars.push({ ch: sql[i + 1], index: i + 1, inString: true });
        i++;
        continue;
      }
      if (ch === inString) {
        if (sql[i + 1] === inString) {
          // 引号翻倍：仍是字面量内部
          chars.push({ ch, index: i, inString: true });
          chars.push({ ch: sql[i + 1], index: i + 1, inString: true });
          i++;
          continue;
        }
        inString = null; // 收尾引号本身也算字面量的一部分
      }
      chars.push({ ch, index: i, inString: true });
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      inString = ch;
      chars.push({ ch, index: i, inString: true });
      continue;
    }
    const next = skipCommentAt(sql, i);
    if (next !== i) {
      i = next - 1; // 整段注释跳过，不进入 chars
      continue;
    }
    chars.push({ ch, index: i, inString: false });
  }
  return chars;
}

/**
 * 剥掉末尾的语句分隔符 `;`（连同其后的空白与注释）。
 *
 * 只处理**末尾**那一个分号：字符串字面量里的分号、内部语句的分号原样保留。
 * 多条语句是否被接受不是这层的事 —— 包装后由数据库判定并报错。
 *
 * 例：`SELECT 1;` → `SELECT 1`；`SELECT 1;\n` → `SELECT 1`；
 *     `SELECT 1; -- 注释` → `SELECT 1`；`SELECT 'a;b'` 保持不变。
 */
function stripTrailingSemicolon(sql) {
  if (typeof sql !== "string") {
    throw new Error(`SQL 必须是字符串，实得 ${Object.prototype.toString.call(sql)}`);
  }
  const chars = scan(sql);

  let end = chars.length - 1;
  while (end >= 0 && !chars[end].inString && /\s/.test(chars[end].ch)) end--;
  if (end >= 0 && !chars[end].inString && chars[end].ch === ";") end--;

  if (end < 0) return "";
  return sql.slice(0, chars[end].index + 1);
}

/**
 * 判一段 SQL 是否「可能是查询」（只做粗筛，给分页入口用）。
 *
 * 去掉前导空白与注释后，首关键字是 select / with / show / describe / desc / explain
 * 即返回 true。**不做 SQL 解析** —— show/describe 在 MySQL 里不能作子查询、包装会失败，
 * 但失败时看到的是数据库的清晰错误，比不给入口好。写操作 / DDL 一律 false。
 */
function isProbablySelect(sql) {
  if (typeof sql !== "string") return false;
  let i = 0;
  while (i < sql.length) {
    if (/\s/.test(sql[i])) {
      i++;
      continue;
    }
    const next = skipCommentAt(sql, i);
    if (next !== i) {
      i = next;
      continue;
    }
    return SELECT_LEADING_RE.test(sql.slice(i));
  }
  return false;
}

/**
 * 把一个用户值转成 LIKE 模式串的**转义后主体**（不含外侧的 %）。
 *
 * 对 `\` `%` `_` 前加 `\`。注意 mysql 字面量层还会把 `\` 再翻倍（sqlLiteral 负责），
 * 所以这里只处理 LIKE 元字符，两者不混在一起。
 */
function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (m) => "\\" + m);
}

const COMPARE_OPS = { eq: "=", ne: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

/** 单个过滤条件 → SQL 片段 */
function buildFilter(f, dialect) {
  const col = quoteIdent(f.column, dialect);
  const op = f.op;

  if (op === "isNull") return `${col} IS NULL`;
  if (op === "isNotNull") return `${col} IS NOT NULL`;

  if (op === "contains" || op === "startsWith") {
    const body = escapeLike(f.value);
    const pattern = op === "contains" ? `%${body}%` : `${body}%`;
    const like = `${col} LIKE ${sqlLiteral(pattern, dialect)}`;
    // SQLite 的 LIKE 没有默认转义符：必须显式写 ESCAPE '\'，
    // 否则模式串里的 `\%` 会被当成字面量「反斜杠 + 任意」而不是转义。
    return dialect === "sqlite" ? `${like} ESCAPE '\\'` : like;
  }

  const cmp = COMPARE_OPS[op];
  if (!cmp) {
    // 未知操作符：静默跳过会让分页结果「比用户以为的多」，比报错危险。
    throw new Error(`不支持的分页过滤操作符：${JSON.stringify(op)}`);
  }
  return `${col} ${cmp} ${sqlLiteral(f.value, dialect)}`;
}

function buildWhere(filters, dialect) {
  if (!Array.isArray(filters) || filters.length === 0) return "";
  return " WHERE " + filters.map((f) => buildFilter(f, dialect)).join(" AND ");
}

function buildOrderBy(sort, dialect) {
  if (!Array.isArray(sort) || sort.length === 0) return "";
  const parts = sort.map((s) => {
    const dir = String(s.dir || "asc").toLowerCase() === "desc" ? "DESC" : "ASC";
    return `${quoteIdent(s.column, dialect)} ${dir}`;
  });
  return " ORDER BY " + parts.join(", ");
}

function assertPagingNumber(name, value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} 必须是非负整数，实得 ${JSON.stringify(value)}`);
  }
}

/**
 * 构造「取全表某一页」的 SQL。
 *
 * @param {object} p
 * @param {string} p.userSql   用户的查询（末尾分号会被剥掉）
 * @param {Array<{column: string, dir?: "asc"|"desc"}>} p.sort
 * @param {Array<{column: string, op: string, value?: unknown}>} p.filters
 * @param {number} p.page      0 起
 * @param {number} p.pageSize  由调用方夹过上限
 * @param {string} p.dialect
 * @returns {string}
 */
function buildPageSql({ userSql, sort, filters, page, pageSize, dialect }) {
  assertPagingNumber("page", page);
  assertPagingNumber("pageSize", pageSize);
  const body = stripTrailingSemicolon(userSql);
  return (
    `SELECT * FROM (${body}) AS dbx_page` +
    buildWhere(filters, dialect) +
    buildOrderBy(sort, dialect) +
    ` LIMIT ${pageSize} OFFSET ${page * pageSize}`
  );
}

/**
 * 构造「全表行数」的 SQL（过滤下推、不带排序与分页 —— 总数与页无关）。
 * 调用方按需（点了「算总数」）才执行，不挂在每次翻页上。
 *
 * @param {object} p
 * @param {string} p.userSql
 * @param {Array} [p.sort]  接收但不使用（保持与 buildPageSql 同形状）；见下
 * @param {Array} [p.filters]
 * @param {string} p.dialect
 * @returns {string}
 */
function buildCountSql({ userSql, filters, dialect }) {
  const body = stripTrailingSemicolon(userSql);
  return `SELECT COUNT(*) FROM (${body}) AS dbx_count` + buildWhere(filters, dialect);
}

module.exports = {
  buildPageSql,
  buildCountSql,
  stripTrailingSemicolon,
  isProbablySelect,
};
