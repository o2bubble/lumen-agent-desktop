// ── 引擎响应的归一化（纯函数，零依赖）──────────────────────────────
//
// dbx-mcp 的 `tools/call` 响应把「执行了几条语句、哪条失败、结果在哪」拆在
// 三个地方，而且形状随语句数变化。以前每个调用点各自解析，同一个坑反复踩：
//
//   · 单条 → `structuredContent.result`（单数）
//   · 多条 → `structuredContent.results`（复数）
//   · 失败 → **只能看 `execution_error === true`**；`error_message` 在成功
//     语句里也有值（存的是语句原文片段），拿它判会把成功的标红
//   · `isError: true` 的响应可能**没有** `structuredContent`（batch 的单条报错）
//   · 拿不到回执 ≠ 成功（「没数据被当成好消息」的典型形态）
//
// 这里的函数只做「引擎 JSON → 领域事实」，不碰进程、不碰网络。
// 调用方仍然自己决定**策略**（面板要降级成文本、结构同步要遇错即抛、
// 分页要拒绝多语句），但不再需要知道字段长什么样。
//
// 测试：lib/engine-adapter.test.cjs

"use strict";

/** MCP 结果的 `content[]` → 文本。非 text 块不参与（引擎只发 text）。 */
function textOf(result) {
  return (result?.content || [])
    .map((c) => (c.type === "text" ? c.text : ""))
    .join("\n");
}

/**
 * MCP 结果 → 查询载荷。
 *
 * 返回：
 *   text       —— 文本内容（错误信息、markdown 表格、影响行数说明都在这里）
 *   isError    —— 引擎明确报错（此时通常没有 statements）
 *   multi      —— 引擎按**多语句脚本**路径执行（`results` 复数）。调用方用它
 *                 决定界面形态（脚本标签 vs 单表），**不用它找数据**
 *   statements —— 原始 QueryResult[]（0..n）。单条/多条都放进同一个数组
 *
 * 不在这里判成败：面板要把失败降级成一条 error 结果，结构同步要直接抛，
 * 两边的策略不同。`isStatementError` 是判单条成败的唯一依据。
 */
function queryPayload(result) {
  const sc = result?.structuredContent;
  const multi = Array.isArray(sc?.results);
  const statements = multi ? sc.results : sc?.result ? [sc.result] : [];
  return { text: textOf(result), isError: !!result?.isError, multi, statements };
}

/**
 * 单条语句是否失败。
 *
 * ⚠️ 只认 `execution_error === true`。成功语句的 `error_message` 也有值
 * （引擎存的是语句原文片段），用 `error_message` 判会把成功语句全标成失败
 * —— 0.7.0 实测踩过。
 */
function isStatementError(stmt) {
  return stmt?.execution_error === true;
}

/** 第一条失败的语句 → `{ index, statement, message }`；全成功 → null。 */
function firstStatementError(statements) {
  const list = Array.isArray(statements) ? statements : [];
  for (let i = 0; i < list.length; i++) {
    if (isStatementError(list[i])) {
      return {
        index: list[i]?.statement_index ?? i,
        statement: list[i],
        message: String(list[i]?.error_message ?? "") || "执行失败",
      };
    }
  }
  return null;
}

/**
 * 恰好一条结果 → 它；0 条或多条 → null。
 *
 * 分页/计数只接受单条：把多语句结果当成一页数据会静默给出错的表。
 * 返回 null 而不是抛，是因为两个调用点的报错文案不同（都要说「加 LIMIT」）。
 */
function singleStatement(payload) {
  const list = payload?.statements;
  return Array.isArray(list) && list.length === 1 ? list[0] : null;
}

/** `results[]` 的 affected_rows 求和（写入操作的影响行数）。 */
function sumAffected(statements) {
  const list = Array.isArray(statements) ? statements : [];
  return list.reduce((sum, r) => sum + (Number(r?.affected_rows) || 0), 0);
}

/**
 * 「这条语句到底生效了吗」—— 执行类调用（结构同步、DDL）的硬判据。
 *
 * 规则：
 *   · 任一条 `execution_error === true` → 抛（带引擎原文）
 *   · 一条回执都没有 → 抛。**拿不到回执不能猜「应该成功了」**
 *   · 否则取最后一条的影响行数与耗时
 *
 * 返回 `{ affectedRows, elapsedMs }`（snake_case 只留在引擎 JSON 里）。
 */
function interpretExecute(payload, started = Date.now()) {
  const statements = Array.isArray(payload?.statements) ? payload.statements : [];
  if (statements.length === 0) {
    throw new Error("数据库没有返回执行回执，无法确认这条语句是否生效");
  }
  const failed = firstStatementError(statements);
  if (failed) throw new Error(failed.message);
  const last = statements[statements.length - 1];
  return {
    affectedRows: last?.affected_rows ?? null,
    elapsedMs: last?.execution_time_ms ?? Date.now() - started,
  };
}

/**
 * `dbx_describe_table` 的 markdown 表格 → 列定义。
 *
 * 只在引擎没给 `structuredContent.columns` 时用（旧版/异常）。形状与结构化
 * 输出对齐：主键列在名字后面带 `(PK)`（这是引擎的文本约定）。
 */
function parseDescribeMarkdown(text) {
  return String(text == null ? "" : text)
    .split("\n")
    .filter((l) => l.trim().startsWith("|"))
    .slice(2)   // 跳过表头与分隔行
    .map((l) => {
      const cells = l.split("|").slice(1, -1).map((c) => c.trim());
      const m = /^(.*?)\s*\(PK\)$/i.exec(cells[0] || "");
      return {
        name: m ? m[1] : cells[0],
        type: cells[1] ?? "",
        nullable: /^yes$/i.test(cells[2] ?? ""),
        key: m ? "PRI" : "",
      };
    })
    .filter((c) => c.name);
}

/** `dbx_describe_table` 响应 → 列定义数组（结构化优先，文本兜底）。 */
function describeColumns(result) {
  const structured = result?.structuredContent?.columns;
  if (Array.isArray(structured)) return structured;
  return parseDescribeMarkdown(textOf(result));
}

module.exports = {
  textOf,
  queryPayload,
  isStatementError,
  firstStatementError,
  singleStatement,
  sumAffected,
  interpretExecute,
  parseDescribeMarkdown,
  describeColumns,
};
