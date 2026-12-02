// ── Excel(.xlsx) → 对象数组 的纯逻辑 ───────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/xlsx-rows.test.mjs
//
// 断言按 spec「Excel 导入」节写：
//   · 日期 → YYYY-MM-DD（时分秒非零才带 T…），本地时间不换算时区
//   · 数字 0 / 布尔 false 是**数据**，不能当空值丢掉
//   · 错误值（#N/A 等）→ null（调用方另行计数）
//   · 任一表头为空 → 明确报「第 N 列表头为空」并中止
//   · 尾部全空列丢弃、全空行跳过

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  normalizeCellValue,
  sheetMatrixToObjects,
  matrixToErrorCount,
  countRangeErrorCells,
  convertSheetToJson,
} = require("./xlsx-rows.cjs");

// ── normalizeCellValue ────────────────────────────────────────────

test("normalizeCellValue：纯日期 → YYYY-MM-DD", () => {
  assert.equal(normalizeCellValue(new Date(2024, 0, 5)), "2024-01-05");
});

test("normalizeCellValue：个月/日补零（不能出现 2024-1-5）", () => {
  assert.equal(normalizeCellValue(new Date(2024, 10, 9)), "2024-11-09");
});

test("normalizeCellValue：带时分秒 → YYYY-MM-DDTHH:mm:ss", () => {
  assert.equal(normalizeCellValue(new Date(2024, 0, 5, 13, 4, 9)), "2024-01-05T13:04:09");
});

test("normalizeCellValue：时分秒全为 0 → 只给日期（不带 T00:00:00）", () => {
  assert.equal(normalizeCellValue(new Date(2024, 0, 5, 0, 0, 0)), "2024-01-05");
});

test("normalizeCellValue：本地时间不换算时区（不出现前一天/后一天）", () => {
  // 本地 00:30 若被当成 UTC 换算，在东八区会变成前一天 16:30
  assert.equal(normalizeCellValue(new Date(2024, 0, 5, 0, 30, 0)), "2024-01-05T00:30:00");
});

test("normalizeCellValue：数字 0 原样（不是空）", () => {
  assert.equal(normalizeCellValue(0), 0);
});

test("normalizeCellValue：布尔 false 原样（不是空）", () => {
  assert.equal(normalizeCellValue(false), false);
});

test("normalizeCellValue：字符串原样（含空串）", () => {
  assert.equal(normalizeCellValue("abc"), "abc");
  assert.equal(normalizeCellValue(""), "");
});

test("normalizeCellValue：null / undefined → null", () => {
  assert.equal(normalizeCellValue(null), null);
  assert.equal(normalizeCellValue(undefined), null);
});

test("normalizeCellValue：Excel 错误码字符串 → null", () => {
  for (const code of ["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NULL!", "#NUM!"]) {
    assert.equal(normalizeCellValue(code), null, code);
  }
});

test("normalizeCellValue：{ error: true } 包装 → null（按类型判定）", () => {
  assert.equal(normalizeCellValue({ error: true }), null);
});

test("normalizeCellValue：普通字符串以 # 开头但不是错误码 → 原样保留", () => {
  assert.equal(normalizeCellValue("#tag"), "#tag");
});

// ── sheetMatrixToObjects ──────────────────────────────────────────

test("sheetMatrixToObjects：第一行为表头 → 对象数组（按列名）", () => {
  const m = [
    ["id", "name"],
    [1, "a"],
    [2, "b"],
  ];
  assert.deepEqual(sheetMatrixToObjects(m), {
    ok: true,
    rows: [
      { id: 1, name: "a" },
      { id: 2, name: "b" },
    ],
  });
});

test("sheetMatrixToObjects：表头全空 / 矩阵为空 → ok:false（没有可导入的数据）", () => {
  assert.equal(sheetMatrixToObjects([]).ok, false);
  assert.equal(sheetMatrixToObjects([[], []]).ok, false);
});

test("sheetMatrixToObjects：任一表头为空 → ok:false 且指出第 N 列（1 起）", () => {
  const m = [
    ["id", "", "name"],
    [1, "x", "a"],
  ];
  const r = sheetMatrixToObjects(m);
  assert.equal(r.ok, false);
  assert.match(r.error, /第 2 列/);
  assert.match(r.error, /表头为空/);
});

test("sheetMatrixToObjects：表头只有空白也算空（不生成「」列名）", () => {
  const r = sheetMatrixToObjects([["id", "   "], [1, 2]]);
  assert.equal(r.ok, false);
  assert.match(r.error, /第 2 列/);
});

test("sheetMatrixToObjects：表头中间的空列即便数据全空也报错（列位置要如实）", () => {
  const r = sheetMatrixToObjects([["a", "", "c"], [1, null, 3]]);
  assert.equal(r.ok, false);
  assert.match(r.error, /第 2 列/);
});

test("sheetMatrixToObjects：尾部全空列丢弃（不报空表头）", () => {
  const m = [
    ["id", "name", null],
    [1, "a", null],
  ];
  assert.deepEqual(sheetMatrixToObjects(m), { ok: true, rows: [{ id: 1, name: "a" }] });
});

test("sheetMatrixToObjects：全空行跳过", () => {
  const m = [
    ["id", "name"],
    [1, "a"],
    [null, null],
    [2, "b"],
  ];
  const r = sheetMatrixToObjects(m);
  assert.equal(r.ok, true);
  assert.equal(r.rows.length, 2);
});

test("sheetMatrixToObjects：值缺失单元格用 null 补齐（对象形状一致）", () => {
  const m = [
    ["id", "name"],
    [1],
  ];
  assert.deepEqual(sheetMatrixToObjects(m), { ok: true, rows: [{ id: 1, name: null }] });
});

test("sheetMatrixToObjects：数字 0 / 布尔 false 不被当成空行丢掉", () => {
  const m = [
    ["n", "flag"],
    [0, false],
  ];
  assert.deepEqual(sheetMatrixToObjects(m), { ok: true, rows: [{ n: 0, flag: false }] });
});

test("sheetMatrixToObjects：headerRow 可选（跳过标题行）", () => {
  const m = [
    ["2024 年报表"],
    ["id", "name"],
    [1, "a"],
  ];
  assert.deepEqual(sheetMatrixToObjects(m, { headerRow: 1 }), { ok: true, rows: [{ id: 1, name: "a" }] });
});

// ── convertSheetToJson（承接 SheetJS 输出的纯逻辑） ────────────────

test("convertSheetToJson：矩阵归一化 + 计错误单元格 + 出 JSON 文本", () => {
  const matrix = [
    ["id", "when", "flag", "bad"],
    [1, new Date(2024, 0, 5), false, { error: true }],
    [2, new Date(2024, 0, 5, 13, 4, 9), true, "#N/A"],
  ];
  const r = convertSheetToJson(matrix);
  assert.equal(r.ok, true);
  assert.equal(matrixToErrorCount(matrix), 2);
  assert.deepEqual(JSON.parse(r.text), [
    { id: 1, when: "2024-01-05", flag: false, bad: null },
    { id: 2, when: "2024-01-05T13:04:09", flag: true, bad: null },
  ]);
});

test("convertSheetToJson：空表头 → ok:false 且 error 转发（不出 JSON）", () => {
  const r = convertSheetToJson([["id", ""], [1, 2]]);
  assert.equal(r.ok, false);
  assert.match(r.error, /第 2 列/);
});

test("convertSheetToJson：错误值字符串也照样计为错误单元格并归 null", () => {
  const m = [["id", "bad"], [1, "#VALUE!"]];
  const r = convertSheetToJson(m);
  assert.equal(r.ok, true);
  assert.equal(matrixToErrorCount(m), 1);
  assert.deepEqual(JSON.parse(r.text), [{ id: 1, bad: null }]);
});

test("convertSheetToJson：整行只有错误值 → 不产生数据行（等同空行），但仍计数", () => {
  const m = [["a"], ["#N/A"]];
  const r = convertSheetToJson(m);
  assert.equal(r.ok, true);
  assert.equal(matrixToErrorCount(m), 1);
  assert.deepEqual(JSON.parse(r.text), []);
});

test("convertSheetToJson：超过 8 MB → ok:false 提前报错（不建议再发给后端）", () => {
  const big = "x".repeat(9 * 1024 * 1024);
  const r = convertSheetToJson([["a"], [big]]);
  assert.equal(r.ok, false);
  assert.match(r.error, /8 ?MB/);
});

// ── countRangeErrorCells（按 range 扫错误单元格） ─────────────────

// 最小假的 ws 工具：只实现组件传进来的三个参数（A1 / A1:B3 两种写法）
const DECODE = (ref) => {
  const [a, b] = ref.includes(":") ? ref.split(":") : [ref, ref];
  const parse = (addr) => ({ c: addr.charCodeAt(0) - 65, r: Number(addr.slice(1)) - 1 });
  return { s: parse(a), e: parse(b) };
};
const ENCODE = ({ r, c }) => String.fromCharCode(65 + c) + (r + 1);

test("countRangeErrorCells：range 内 t:\"e\" 的格都数（含被 sheet_to_json 压成 null 的）", () => {
  const ws = { "!ref": "A1:B3", A1: { t: "s" }, B1: { t: "s" }, A2: { t: "n" }, B2: { t: "e" }, A3: { t: "e" } };
  assert.equal(countRangeErrorCells(ws, (a) => ws[a], DECODE, ENCODE), 2);
});

test("countRangeErrorCells：没有 !ref / 空表 → 0", () => {
  assert.equal(countRangeErrorCells({}, () => undefined, DECODE, ENCODE), 0);
});
