// ── 大表分页模式的纯逻辑（spec P0 / D0 / D7）────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/page-mode.test.mjs
//
// 断言全部按 spec 写：
//   · 截断横幅在**用户操作之前**就该出现（不等排序/过滤）
//   · 没有排序条件时警告「翻页可能重复或遗漏」
//   · 两种模式的语义差异写成给用户看的提示（不是 bug，但要说明是取舍）
//   · paged 模式下图表 / 导出置灰并说明原因；**不给「导出当前页」**

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  shouldShowTruncationBanner,
  pagedSortWarning,
  pagedModeNotice,
  SEMANTIC_DIFFERENCES,
  chartBlockedReason,
  exportBlockedReason,
} = require("./page-mode.cjs");

// ── 截断横幅 ──

test("截断且本地模式：横幅出现 —— 与有没有排序/过滤无关", () => {
  assert.equal(shouldShowTruncationBanner({ truncated: true }, "local"), true);
});

test("未截断：不出现横幅（本地拿到的就是全量）", () => {
  assert.equal(shouldShowTruncationBanner({ truncated: false }, "local"), false);
  assert.equal(shouldShowTruncationBanner({}, "local"), false);
});

test("已是分页模式：不再显示「改用分页」横幅（已经用上了）", () => {
  assert.equal(shouldShowTruncationBanner({ truncated: true }, "paged"), false);
});

// ── 无排序警告 ──

test("分页模式下没有排序：给出「可能重复或遗漏」警告", () => {
  const w = pagedSortWarning("paged", []);
  assert.ok(w && w.includes("重复") && w.includes("遗漏"), `实际: ${w}`);
});

test("分页模式下有排序：不再警告；本地模式也不警告", () => {
  assert.equal(pagedSortWarning("paged", [{ column: "id", dir: "asc" }]), null);
  assert.equal(pagedSortWarning("local", []), null);
});

// ── 切换提示 ──

test("切到分页：一次性提示说明排序与过滤现在作用于全表", () => {
  const n = pagedModeNotice("paged");
  assert.ok(n && n.includes("全表"), `实际: ${n}`);
});

test("切回本地：提示排序又只作用于已取回的行", () => {
  const n = pagedModeNotice("local");
  assert.ok(n && n.includes("已取回"), `实际: ${n}`);
});

// ── 语义差异（必须写进 UI）──

test("语义差异覆盖 contains 大小写与 gt/lt 数值优先两条", () => {
  const all = SEMANTIC_DIFFERENCES.join("\n");
  assert.ok(all.includes("contains") && all.includes("大小写"), all);
  assert.ok(all.includes("gt") && all.includes("数值"), all);
});

// ── 图表 / 导出置灰 ──

test("分页模式下图表与导出都置灰，并说明只拿得到当前页", () => {
  for (const r of [chartBlockedReason("paged"), exportBlockedReason("paged")]) {
    assert.ok(r && r.includes("当前页"), `实际: ${r}`);
  }
});

test("导出说明给出全表导出的出路，且**不**提供「导出当前页」", () => {
  const r = exportBlockedReason("paged");
  assert.ok(r.includes("INTO OUTFILE") || r.includes("分批"), r);
  assert.ok(!r.includes("导出当前页") || r.includes("不提供"), r);
});

test("本地模式：图表与导出可用（返回 null）", () => {
  assert.equal(chartBlockedReason("local"), null);
  assert.equal(exportBlockedReason("local"), null);
});

// ── 「能不能分页」的判定不在这里 ──
//
// 它由服务端 `isProbablySelect` 判定、随 `/api/query` 的 `result.canPage` 下发。
// 前端曾复制过一份同规则的正则 —— 两份分居不同构建单元，改一边漏一边就会
// 出现「服务端拒绝分页、前端却给了入口」。所以这里的测试也一并删掉，
// 判定归 `lib/page-sql.test.mjs` 与 `server.page.test.cjs` 覆盖。
