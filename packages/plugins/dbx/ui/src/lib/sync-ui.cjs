// ── 结构同步对话框的纯逻辑（spec P0 / D1 / D3 / D5 / D6）──
//
// 运行: node --test src/lib/sync-ui.test.mjs
//
// 这里只放「对话框要拿到的判断」——分组、计数、按钮闸门、如实报告文案。
// 渲染在 components/diff/SyncDialog.tsx；网络在 state/syncStore.ts。
// 单独抽出来的理由（本仓惯例，见 page-mode.cjs / import-ui.cjs）：
//   · 这些判断是给用户看的口径，跨会话必须一模一样 —— 钉进测试才不会被改飘
//   · 「前 N-1 条已生效」这种文案写错一次 = 用户以为什么都没发生，代价极大

"use strict";

// D6：风险的四个标号（与 lib/schema-sync.cjs 的 RISK 同值）
//   safe     → 🟢 新建/新增，不影响现有数据
//   slow     → 🟠 大表可能锁表较久
//   mayFail  → 🟠 现有数据不满足会失败
//   willFail → 🟠 表非空时一定失败
// 任何**不是 safe** 的（含未知值）都归「可能失败或较慢」—— 宁可警告过头。

/**
 * 按风险把语句分两组。**保持脚本原顺序**（脚本顺序 = 执行顺序，打乱就错了）。
 * @param {Array<{risk?: string}>} statements
 * @returns {{ safe: object[], risky: object[] }}
 */
function partitionStatements(statements) {
  const safe = [];
  const risky = [];
  for (const s of Array.isArray(statements) ? statements : []) {
    if (s && s.risk === "safe") safe.push(s);
    else risky.push(s);
  }
  return { safe, risky };
}

/**
 * D3：被跳过的危险项分类。三类**互斥且覆盖全部**（不丢项）：
 *   typeChanges —— 改类型/可空性等「改」类变更（正文含「改类型」），最需要人看
 *   targetOnly  —— 目标侧多出来的（不会自动删，避免误以为漏了）
 *   other       —— 其余需人工确认的（改索引/改外键等）
 * @param {Array<{table:string, kind:string, name:string, reason:string}>} skipped
 */
function partitionSkipped(skipped) {
  const typeChanges = [];
  const targetOnly = [];
  const other = [];
  for (const item of Array.isArray(skipped) ? skipped : []) {
    if (!item) continue;
    // 按 `code` 分组，**不看 reason 文案** —— 文案是给人看的，随时可能改；
    // 早先按 `includes("改类型")` 分支，文案一调整个分组就静默错位。
    const code = typeof item.code === "string" ? item.code : "";
    if (code === "typeChange") typeChanges.push(item);
    else if (code === "targetOnly") targetOnly.push(item);
    else other.push(item);
  }
  return { typeChanges, targetOnly, other };
}

/**
 * 预览摘要：两组计数 + 是否还有可执行项（决定执行按钮能不能点）。
 * @param {{statements?: object[], skipped?: object[]}} plan
 */
function summarizePreview(plan) {
  const statements = Array.isArray(plan?.statements) ? plan.statements : [];
  const { safe, risky } = partitionStatements(statements);
  const skipped = Array.isArray(plan?.skipped) ? plan.skipped : [];
  return {
    total: statements.length,
    safeCount: safe.length,
    riskyCount: risky.length,
    skippedCount: skipped.length,
    hasExecutable: statements.length > 0,
  };
}

/**
 * D1 + 闸门：执行按钮是否可点。
 *   · 必须有可执行语句
 *   · 必须勾了「我了解这些操作无法回滚」
 *   · 不能在执行中（防重复点）
 */
function canExecute({ hasExecutable, acknowledged, busy }) {
  return hasExecutable === true && acknowledged === true && busy !== true;
}

/**
 * D5：中途失败的如实文案。
 *
 * stoppedAt 是**失败那条的 0-based 下标**（见 server.cjs executeSchemaSync）。
 * 用户看到的是 1-based：stoppedAt=2 → 「第 3 条失败，前 2 条已生效」。
 *
 * ⚠️ **绝不写「执行失败」** —— 那会被读成「什么都没发生」，而前 N-1 条已经
 * 真的写进库了（DDL 隐式提交，无法回滚）。这是本期最重要的措辞约定。
 */
function executeFailureText(result) {
  const stoppedAt = Number(result?.stoppedAt);
  const nth = Number.isFinite(stoppedAt) ? stoppedAt + 1 : null;
  const before = Number.isFinite(stoppedAt) ? stoppedAt : 0;
  const failed = Array.isArray(result?.executed)
    ? result.executed.find((x) => x && x.ok === false)
    : undefined;
  const rawError = failed && typeof failed.error === "string" && failed.error !== ""
    ? failed.error
    : "（数据库没有返回错误详情）";

  if (nth === null) {
    // 没有 stoppedAt 的异常形状 —— 仍按「至少有一条失败」处理，不编造「全成功」
    return `有语句未能执行，数据库原始错误：${rawError}`;
  }
  const where = failed ? `（${failed.kind} ${failed.table ?? ""}）`.replace(/\s+）/, "）") : "";
  return `在第 ${nth} 条失败，前 ${before} 条已生效${where}。数据库原始错误：${rawError}`;
}

/**
 * D5：全部成功的文案。**只有真的全部成功才调用它**；调用方要先判 allOk。
 * 返回的字符串在「并非全成功」时**不含**「全部执行成功」—— 防误用（见测试）。
 */
function executeSuccessText(result) {
  const total = Number(result?.total) || (Array.isArray(result?.executed) ? result.executed.length : 0);
  const allOk = result?.allOk === true && (result?.executed || []).every((x) => x && x.ok !== false);
  if (!allOk) {
    // 调用方误用时落到如实文案，而不是谎报全成功
    return executeFailureText(result);
  }
  return `${total} 条全部执行成功`;
}

// 给图例用：提示用户「哪些是改、本期不做」——这些都是 change 语义
const DANGEROUS_CHANGE_KINDS = Object.freeze(["改类型", "改可空性", "改索引", "改外键", "改主键"]);

// 不可回滚警告（必须显眼，放预览顶部）
const UNRECOVERABLE_NOTICE = "DDL 执行后无法回滚（MySQL 会隐式提交事务）。请确认方向与脚本无误。";

module.exports = {
  partitionStatements,
  partitionSkipped,
  summarizePreview,
  canExecute,
  executeFailureText,
  executeSuccessText,
  DANGEROUS_CHANGE_KINDS,
  UNRECOVERABLE_NOTICE,
};
