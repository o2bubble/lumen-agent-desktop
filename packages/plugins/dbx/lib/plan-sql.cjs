// ── 执行计划：语句校验 + 方言分派（纯函数，零依赖）──
//
// EXPLAIN 前缀是**拼在用户 SQL 前面**的（`EXPLAIN QUERY PLAN <用户 SQL>`），
// 所以校验是安全边界，不是语法检查。端点可被直接调用，校验在本层（server 用）
// 而不是前端。
//
// ## 只做两件事（spec D7）
//
//   1. 单语句：去掉首尾空白、剥掉末尾一个 `;` 之后，内部不许再有 `;`。
//      `SELECT 1; DROP TABLE t` 的后半段会被引擎真的执行 —— 这是唯一的逃逸口。
//   2. 首关键字白名单：SELECT / WITH / INSERT / UPDATE / DELETE / REPLACE。
//      DDL、SET、USE、PRAGMA 等无法解释或会改会话状态。
//
// **不做**关键字黑名单（注释里的 DROP 不该被拦，真正的 DROP 开头已被白名单挡住），
// **不做** SQL 结构正则 —— 任何「猜 SQL 长什么样」的解析都在这里长出 bug。
//
// ## 方言
//
// 只支持 sqlite（EXPLAIN QUERY PLAN）与 mysql（EXPLAIN FORMAT=JSON）：两者都已真机
// 跑通。PG 本版无法验证 → 返回 null（不抛错、不猜默认）。方言名先 trim + 小写
// 再判断，与 lib/er-sql.cjs 的 dialectOf 同口径；但不 import 它 —— 那个模块是 ER
// 专用的，为复用一行映射把两件事耦上不值得。

"use strict";

// 不允许用作 EXPLAIN 目标的首关键字（spec D7）。WITH 在列：CTE 也是查询。
const ALLOWED_LEADING = new Set(["select", "with", "insert", "update", "delete", "replace"]);

/**
 * 校验一条 SQL 能否安全地拼在 EXPLAIN 前缀后面。
 *
 * @param {string} sql
 * @returns {{ ok: true, sql: string } | { ok: false, reason: string }}
 *   ok=true 时 sql 是**规范化后**的语句（去掉首尾空白与末尾单个分号）。
 */
function validateExplainTarget(sql) {
  if (typeof sql !== "string") {
    return { ok: false, reason: "SQL 必须是非空字符串" };
  }

  let body = sql.trim();

  // 末尾允许一个分号（`SELECT 1;` 是常见写法），剥掉它。
  if (body.endsWith(";")) body = body.slice(0, -1).trim();

  if (body.length === 0) {
    return { ok: false, reason: "SQL 为空" };
  }

  // 剥掉末尾分号后内部还有分号 = 多语句。注意末尾的 `;` 已在上面剥掉，
  // 所以 `SELECT 1;;` 这类也会走到这里被拒。
  if (body.includes(";")) {
    return { ok: false, reason: "只允许单条语句（SQL 内部还有分号）" };
  }

  // 首个词；允许前面有一个 `(`（`(SELECT 1)` 整体当一条语句）。
  // 这里的 `(` 只剥一次：`((SELECT 1))` 不算常规写法，交给下面的白名单拒绝。
  const leading = body.startsWith("(") ? body.slice(1).trimStart() : body;
  const m = /^[A-Za-z_]+/.exec(leading);

  if (!m) {
    return { ok: false, reason: "无法识别语句首关键字" };
  }

  const keyword = m[0];
  if (!ALLOWED_LEADING.has(keyword.toLowerCase())) {
    return {
      ok: false,
      reason: `不支持的语句类型：${keyword}（只接受 SELECT / WITH / INSERT / UPDATE / DELETE / REPLACE）`,
    };
  }

  return { ok: true, sql: body };
}

/**
 * 该方言发什么 EXPLAIN 语句；不认识的方言返回 null。
 *
 * @param {string | null | undefined} dialect
 * @param {string} sql 已通过 validateExplainTarget 的目标语句
 * @returns {string | null}
 */
function planStatement(dialect, sql) {
  if (typeof dialect !== "string") return null;
  switch (dialect.trim().toLowerCase()) {
    case "sqlite":
    case "sqlite3":
      return `EXPLAIN QUERY PLAN ${sql}`;
    case "mysql":
    case "mariadb":
      return `EXPLAIN FORMAT=JSON ${sql}`;
    default:
      // pg / postgres / 未知：本版不支持（无法验证）
      return null;
  }
}

module.exports = { validateExplainTarget, planStatement };
