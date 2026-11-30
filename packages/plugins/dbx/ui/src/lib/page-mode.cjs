// ── 大表分页模式的展示逻辑（纯函数，零依赖）────────────────────────
//
// spec P0 / D0 / D7 里「什么时候提示什么」的判断集中在这里，组件只负责渲染。
// 放成纯函数的原因：这些判据是给用户的**语义说明**，不是布局 ——
// 出错时用户会得出错误结论（以为排序作用于全表），因此每条都有单测钉住。
//
// 「这条 SQL 能不能分页」的判定**不在这里** —— 它由服务端 `isProbablySelect`
// 判定后随 `/api/query` 的 `result.canPage` 下发（见 resultStore 的 lastRun）。
// 早先这里复制过一份同规则的正则，与实际判定分居两个构建单元：改一边漏一边时，
// 会出现「服务端拒绝分页、前端却给了入口」，而两边各自测各自的全绿。
//
// 运行测试: node --test src/lib/page-mode.test.mjs

"use strict";

/**
 * 截断横幅是否显示。
 *
 * **不等用户操作**：`truncated === true` 且还在本地模式就显示 ——
 * 本地模式下排序过滤只作用于前 N 行，而界面按全表呈现，这是静默的错答案。
 * 已切到分页模式就不再显示「改用分页」（已经用上了）。
 */
function shouldShowTruncationBanner(result, mode) {
  return !!result && result.truncated === true && mode === "local";
}

/** 分页模式下没有排序键时：OFFSET 翻页可能重复或漏行（业界一致的问题）。 */
function pagedSortWarning(mode, sort) {
  if (mode !== "paged") return null;
  if (Array.isArray(sort) && sort.length > 0) return null;
  return "建议先按某一列排序，否则翻页可能出现重复或遗漏";
}

/** 切换模式后的一次性提示：说清排序过滤的作用范围变成了什么。 */
function pagedModeNotice(mode) {
  return mode === "paged"
    ? "已切换：排序与过滤现在作用于全表（不再只是已取回的行）。"
    : "已切回本地：排序与过滤又只作用于已取回的行（前 9000 行）。";
}

/**
 * 两种模式的**语义差异**。这是取舍不是 bug，但用户必须知道 ——
 * 否则「同一个过滤条件在两种模式下结果不同」会被当成故障。
 */
const SEMANTIC_DIFFERENCES = [
  "contains：本地模式恒不区分大小写；数据库 LIKE 是否区分取决于列的排序规则",
  "gt/lt：本地模式数值优先（\"10\" > \"9\"）；数据库按列类型比较",
];

/** 分页模式下图表不可用的原因（D7：拿一页画图会把「第 1 页」冒充全量）。 */
function chartBlockedReason(mode) {
  if (mode !== "paged") return null;
  return "数据库分页模式下图表不可用：只拿得到当前页，画图会把一页当成全量。切回本地模式可看已取回行的形状。";
}

/**
 * 分页模式下导出不可用的原因（D7）。
 * **不给「导出当前页」** —— 那个按钮最容易被当成「导出全部」误用。
 */
function exportBlockedReason(mode) {
  if (mode !== "paged") return null;
  return "数据库分页模式下导出不可用：只拿得到当前页。想导出全表请用 SELECT ... INTO OUTFILE 或分批导出（不提供「导出当前页」，以免被当成导出全部）。";
}

module.exports = {
  shouldShowTruncationBanner,
  pagedSortWarning,
  pagedModeNotice,
  SEMANTIC_DIFFERENCES,
  chartBlockedReason,
  exportBlockedReason,
};
