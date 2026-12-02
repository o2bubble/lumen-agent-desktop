// ── 引擎响应归一化（纯逻辑）────────────────────────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test lib/engine-adapter.test.cjs
//
// 这里钉住的是「引擎 JSON → 领域事实」的映射，全部是实测过的形状：
//   · 单条 result / 多条 results
//   · 失败只认 execution_error（error_message 在成功语句里也有值）
//   · isError 响应可能没有 structuredContent
//   · 没有回执 ≠ 成功
// 策略（降级 / 抛错 / 拒绝多语句）留给调用方，不在这里测。

const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  textOf,
  queryPayload,
  isStatementError,
  firstStatementError,
  singleStatement,
  sumAffected,
  interpretExecute,
  parseDescribeMarkdown,
  describeColumns,
} = require("./engine-adapter.cjs");

/** 一条文本 content。 */
const textContent = (t) => ({ type: "text", text: t });

// ── textOf ───────────────────────────────────────────────────────

test("textOf：多块文本按原顺序换行连接；非 text 块占一个空行", () => {
  // 与改造前 6 处手写的 content.map(t => t.text).join("\n") 逐字一致 ——
  // 这里不做「过滤空块」的优化，否则错误文本的换行位置会变。
  assert.equal(
    textOf({ content: [textContent("第一行"), { type: "image", data: "x" }, textContent("第二行")] }),
    "第一行\n\n第二行",
  );
});

test("textOf：没有 content → 空串（不是 undefined）", () => {
  assert.equal(textOf({}), "");
  assert.equal(textOf(undefined), "");
});

// ── queryPayload ─────────────────────────────────────────────────

test("queryPayload：单条 result → statements 一个元素，multi=false", () => {
  const qr = { columns: ["a"], rows: [[1]], affected_rows: 0 };
  const p = queryPayload({ structuredContent: { result: qr }, content: [textContent("表")] });
  assert.deepEqual(p.statements, [qr]);
  assert.equal(p.multi, false);
  assert.equal(p.isError, false);
  assert.equal(p.text, "表");
});

test("queryPayload：多条 results → 全部进 statements，multi=true", () => {
  const a = { columns: ["a"], rows: [[1]] };
  const b = { columns: [], rows: [], affected_rows: 2 };
  const p = queryPayload({ structuredContent: { results: [a, b] } });
  assert.deepEqual(p.statements, [a, b]);
  assert.equal(p.multi, true);
});

test("queryPayload：既无 result 也无 results → 空数组（DDL 之外的异常形状）", () => {
  const p = queryPayload({ structuredContent: {} });
  assert.deepEqual(p.statements, []);
  assert.equal(p.multi, false);
});

test("queryPayload：isError 与 text 原样带出（策略由调用方定）", () => {
  const p = queryPayload({ isError: true, content: [textContent("ERROR 1146")] });
  assert.equal(p.isError, true);
  assert.equal(p.text, "ERROR 1146");
  assert.deepEqual(p.statements, []);
});

test("queryPayload：undefined / null 响应不崩，给出空载荷", () => {
  for (const raw of [undefined, null, {}]) {
    assert.deepEqual(queryPayload(raw), { text: "", isError: false, multi: false, statements: [] });
  }
});

// ── 成败判定 ─────────────────────────────────────────────────────

test("isStatementError：只认 execution_error === true", () => {
  assert.equal(isStatementError({ execution_error: true }), true);
  assert.equal(isStatementError({ execution_error: "true" }), false, "字符串不算");
  assert.equal(isStatementError({ execution_error: false, error_message: "原文片段" }), false);
  assert.equal(
    isStatementError({ error_message: "SELECT 1" }),
    false,
    "成功语句的 error_message 有值，不能拿来判失败",
  );
});

test("firstStatementError：返回 index/statement/message；全成功 → null", () => {
  const bad = { statement_index: 3, execution_error: true, error_message: "ERROR 1064" };
  const hit = firstStatementError([{ statement_index: 0 }, bad]);
  assert.equal(hit.index, 3);
  assert.equal(hit.statement, bad);
  assert.equal(hit.message, "ERROR 1064");
  assert.equal(firstStatementError([{ statement_index: 0 }]), null);
  assert.equal(firstStatementError([]), null);
});

test("firstStatementError：没有 statement_index 时用数组下标；无错误文本给默认话", () => {
  const hit = firstStatementError([{}, { execution_error: true }]);
  assert.equal(hit.index, 1);
  assert.equal(hit.message, "执行失败");
});

// ── 单条 / 影响行数 ──────────────────────────────────────────────

test("singleStatement：恰好一条才返回，0 条与多条都返回 null", () => {
  assert.equal(singleStatement({ statements: [{ a: 1 }] })?.a, 1);
  assert.equal(singleStatement({ statements: [] }), null);
  assert.equal(singleStatement({ statements: [{ a: 1 }, { b: 2 }] }), null);
  assert.equal(singleStatement(undefined), null);
});

test("sumAffected：累加，缺字段按 0", () => {
  assert.equal(sumAffected([{ affected_rows: 2 }, {}, { affected_rows: "3" }]), 5);
  assert.equal(sumAffected(undefined), 0);
});

// ── interpretExecute ────────────────────────────────────────────
//
// 2026-11-30 结构同步的事故：调用点只读 `structuredContent.result`（单数），
// 引擎回 `results`（复数）时读到 undefined → 不抛错 → 失败被静默计成 ok。
// 现在「形状 → statements[]」在 queryPayload 里、判失败在 isStatementError 里，
// 这里钉住两者组合后的结果。

test("interpretExecute：单条成功 → 取它的影响行数与耗时", () => {
  const r = interpretExecute(
    { statements: [{ affected_rows: 3, execution_time_ms: 7 }] },
    0,
  );
  assert.deepEqual(r, { affectedRows: 3, elapsedMs: 7 });
});

test("interpretExecute：多条成功 → 取最后一条", () => {
  const r = interpretExecute(
    { statements: [{ affected_rows: 1, execution_time_ms: 1 }, { affected_rows: 2, execution_time_ms: 9 }] },
    0,
  );
  assert.deepEqual(r, { affectedRows: 2, elapsedMs: 9 });
});

test("interpretExecute：任一条 execution_error → 抛（失败不能被当成成功）", () => {
  assert.throws(
    () => interpretExecute({
      statements: [{ affected_rows: 1 }, { execution_error: true, error_message: "ERROR 1064: 语法错" }],
    }),
    /ERROR 1064/,
  );
});

test("interpretExecute：空回执 → 抛，不猜「应该成功了」", () => {
  assert.throws(() => interpretExecute({ statements: [] }, 0), /没有返回执行回执/);
  assert.throws(() => interpretExecute(undefined, 0), /没有返回执行回执/);
});

test("interpretExecute：缺 execution_time_ms → 用传入的起点算耗时", () => {
  const r = interpretExecute({ statements: [{ affected_rows: 0 }] }, Date.now() - 50);
  assert.ok(Number.isFinite(r.elapsedMs) && r.elapsedMs >= 50);
});

// ── describe ────────────────────────────────────────────────────

test("describeColumns：优先用结构化输出（连接名/类型含 | 也不会被切错）", () => {
  const cols = [{ name: "id", type: "INTEGER", nullable: false, key: "PRI" }];
  assert.deepEqual(describeColumns({ structuredContent: { columns: cols } }), cols);
});

test("parseDescribeMarkdown：读 name/type/nullable，主键标 PRI", () => {
  const text = [
    "| Column | Type | Nullable |",
    "|--------|------|----------|",
    "| id (PK) | INTEGER | no |",
    "| name | TEXT | yes |",
  ].join("\n");
  assert.deepEqual(parseDescribeMarkdown(text), [
    { name: "id", type: "INTEGER", nullable: false, key: "PRI" },
    { name: "name", type: "TEXT", nullable: true, key: "" },
  ]);
});

test("describeColumns：没有结构化输出时回退到 markdown 文本", () => {
  const text = ["| Column | Type | Nullable |", "|---|---|---|", "| id (PK) | INTEGER | no |"].join("\n");
  const cols = describeColumns({ content: [textContent(text)] });
  assert.deepEqual(cols, [{ name: "id", type: "INTEGER", nullable: false, key: "PRI" }]);
});

test("describeColumns：两者都没有 → 空数组（调用方按「无列」报错）", () => {
  assert.deepEqual(describeColumns({}), []);
});
