// ── 导入对话框的纯逻辑 ────────────────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/import-ui.test.mjs
//
// 断言按 spec P3 / D4 / D5 / D6b 写：
//   · 格式按文件名后缀判（不是内容嗅探）—— 后端要 format 字段选 parseCsv / parseJson
//   · 「导入数据」只在**当前结果来自点表名打开**时可用（手写 SQL 不知道往哪导）
//   · 失败行要能按**行号 → 下划线行号**检索：行号不可读等于报不出错
//   · 转换成功/被阻断时给的提示必须与 canExecute 一致（不出现「能导」却不可点的情况）

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { formatOfFile, uploadFormat, importDisabledReason, sampleHeaders, failureRowLines } = require("./import-ui.cjs");

test("formatOfFile：.csv → csv（不区分大小写）", () => {
  assert.equal(formatOfFile("data.csv"), "csv");
  assert.equal(formatOfFile("DATA.CSV"), "csv");
});

test("formatOfFile：.json → json", () => {
  assert.equal(formatOfFile("data.json"), "json");
  assert.equal(formatOfFile("DATA.Json"), "json");
});

test("formatOfFile：.xlsx → xlsx（不区分大小写）", () => {
  assert.equal(formatOfFile("book.xlsx"), "xlsx");
  assert.equal(formatOfFile("BOOK.XLSX"), "xlsx");
  // 老格式 .xls 不支持（SheetJS 能读，但票据只要求 .xlsx；不悄悄认）
  assert.equal(formatOfFile("book.xls"), null);
});

test("formatOfFile：别的后缀 / 无后缀 → null（不是内容嗅探）", () => {
  assert.equal(formatOfFile("data.txt"), null);
  assert.equal(formatOfFile("data"), null);
  // 名字里带 csv 但不是 .csv 后缀 —— 不认
  assert.equal(formatOfFile("csv.json.bak"), null);
});

test("uploadFormat：xlsx 已转成 JSON 文本 → 发给后端时是 json", () => {
  assert.equal(uploadFormat("xlsx"), "json");
  assert.equal(uploadFormat("csv"), "csv");
  assert.equal(uploadFormat("json"), "json");
});

test("importDisabledReason：手写 SQL（无 target）→ 给出原因", () => {
  const r = importDisabledReason(null);
  assert.ok(r && r.length > 0, "必须给出禁用原因（tooltip 用）");
  assert.match(r, /表/);
});

test("importDisabledReason：从表名打开（有 target）→ null（可用）", () => {
  assert.equal(importDisabledReason({ connectionId: "c", database: "d", table: "t" }), null);
});

test("sampleHeaders：按目标表列顺序，未映射的列也占位（与 sampleRows 逐位对齐）", () => {
  // 目标表列序 id, name, note；文件只映射到 name、id（文件列顺序无关）
  const targetColumns = [{ name: "id" }, { name: "name" }, { name: "note" }];
  const mapping = [
    { fileColumn: "Name", targetColumn: "name", convertOk: true },
    { fileColumn: "ID", targetColumn: "id", convertOk: true },
  ];
  // sampleRows 是 [id, name, note] 顺序（服务端按 targetColumns 摊开）——
  // 表头必须同序，否则值显示在错误的列下。
  assert.deepEqual(sampleHeaders(targetColumns, mapping), [
    { name: "id", mapped: true },
    { name: "name", mapped: true },
    { name: "note", mapped: false },
  ]);
});

test("sampleHeaders：没映射任何列 → 全部 mapped:false（列数仍与 sampleRows 一致）", () => {
  const targetColumns = [{ name: "a" }, { name: "b" }];
  const mapping = [{ fileColumn: "x", targetColumn: null, convertOk: true }];
  assert.deepEqual(sampleHeaders(targetColumns, mapping), [
    { name: "a", mapped: false },
    { name: "b", mapped: false },
  ]);
});

test("failureRowLines：按行号分组，每条带列名原值原因", () => {
  const failures = [
    { row: 2, column: "n", value: "abc", reason: "不是整数" },
    { row: 2, column: "m", value: "x", reason: "不是整数" },
    { row: 5, column: "n", value: "y", reason: "不是整数" },
  ];
  const lines = failureRowLines(failures);
  assert.equal(lines.length, 3, "每处失败一行，不合并掉");
  assert.equal(lines[0].row, 2);
  assert.match(lines[0].text, /「n」/);
  assert.match(lines[0].text, /"abc"/);
  assert.match(lines[0].text, /不是整数/);
  assert.equal(lines[2].row, 5);
});

test("failureRowLines：原值里含引号也不丢信息", () => {
  // 原值走 JSON.stringify：引号被转义成 \"，但往返可解析回原值，信息不丢
  const lines = failureRowLines([{ row: 1, column: "c", value: 'a"b', reason: "坏" }]);
  assert.ok(lines[0].text.includes(JSON.stringify('a"b')), "原值必须以 JSON 形式出现");
  assert.match(lines[0].text, /坏/);
});
