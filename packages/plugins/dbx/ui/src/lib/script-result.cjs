// ── 脚本结果逐条视图的纯逻辑 ────────────────────────────────────────
//
// 类型声明见 script-result.d.cts，测试见 script-result.test.mjs。
// 这里有判断的是「默认选哪条」—— 属于产品决策（spec D2），不放在组件里靠猜。

"use strict";

/**
 * 默认选中哪一条语句（返回 statements 数组的**位置**，不是语句自带的 index）。
 *
 * 规则按 spec D2 / P2：
 *   1. 有 kind === "error" 的 → 选第一条这样的
 *   2. 否则若给定了 stoppedAtIndex（引擎只返回前 N 条、后面没执行）→ 选那一条。
 *      ⚠️ 停下时引擎**不会**补一条 error 结果，所以「停在那」本身就是出错信号；
 *      只看 kind 会把中途停止的脚本当成全成功。
 *   3. 都不是 → 选第 1 条（位置 0）
 *
 * @param {{index: number, kind: string}[]} statements
 * @param {number} [stoppedAtIndex] 停止处的**位置**（与 statements 数组下标同口径）
 */
function defaultStatementIndex(statements, stoppedAtIndex) {
  if (!Array.isArray(statements) || statements.length === 0) return 0;
  const err = statements.findIndex((s) => s && s.kind === "error");
  if (err >= 0) return err;
  if (
    typeof stoppedAtIndex === "number" &&
    stoppedAtIndex >= 0 &&
    stoppedAtIndex < statements.length
  ) {
    return stoppedAtIndex;
  }
  return 0;
}

/**
 * 「在第 N 条处停止」的提示文本；全部执行完返回 null（不显示该行）。
 *
 * ⚠️ 只说停在第几条、后面未执行 —— **绝不写「还有 N 条未执行」**：
 * 引擎不给总条数，我们也不知道后面有几条，硬编数字就是撒谎。
 *
 * @param {number|null|undefined} stoppedAtIndex 0 起的位置
 */
function stoppedHint(stoppedAtIndex) {
  if (typeof stoppedAtIndex !== "number") return null;
  return `在第 ${stoppedAtIndex + 1} 条处停止，后面的语句未执行`;
}

/**
 * 某条表格语句「可能被 100 行上限截断」时给醒目提示，否则 null。
 *
 * 条件：kind === "table" 且行数**达到了上限**（>= cap）。
 * 原因（spec P2）：引擎脚本内每条查询最多回 100 行，且不返回 truncated ——
 * 恰好 100 行时用户会以为数据只有 100 行，这是「没数据被当成好消息」的典型形态。
 * 没到上限就不打扰。
 *
 * @param {{kind: string, rows?: unknown[][]}} statement
 * @param {number} cap rowCapPerStatement
 */
function capNotice(statement, cap) {
  if (!statement || statement.kind !== "table") return null;
  const n = Array.isArray(statement.rows) ? statement.rows.length : 0;
  if (n >= cap) {
    return `本条结果已达 ${cap} 行上限，可能还有更多；要看全量请单独执行这条语句`;
  }
  return null;
}

module.exports = { defaultStatementIndex, stoppedHint, capNotice };
