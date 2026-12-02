// ── xlsx 全链路集成（真 SheetJS） ─────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/xlsx-integration.test.mjs
//
// 与 xlsx-rows.test.mjs 的分工：那边用**手造矩阵**测纯逻辑；这里用
// `XLSX.utils.aoa_to_sheet` 造一张真工作表，走与 ImportDialog 相同的调用链：
//   sheet_to_json({header:1, raw:true}) → convertSheetToJson → JSON.parse
// 目的是抓「纯逻辑对的，但 SheetJS 实际给的形状不是那样」的漂移
// （例如日期给的是序列号而不是 Date、错误值给的是对象还是字符串）。

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx");
const { convertSheetToJson } = require("./xlsx-rows.cjs");

/** 与 ImportDialog 相同的读法：defval:null 让缺失单元格/null 占位（不裁尾列）。 */
function sheetToJson(ws) {
  return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, blankrows: false, defval: null });
}

/** 按 range 数真错误单元格（组件的计数口径）。 */
function countErrorCells(ws) {
  if (!ws["!ref"]) return 0;
  const r = XLSX.utils.decode_range(ws["!ref"]);
  let n = 0;
  for (let rr = r.s.r; rr <= r.e.r; rr++)
    for (let cc = r.s.c; cc <= r.e.c; cc++) {
      const c = ws[XLSX.utils.encode_cell({ r: rr, c: cc })];
      if (c && c.t === "e") n++;
    }
  return n;
}

/** 按 ImportDialog 的做法走一遍真 .xlsx 字节（写盘再读回来）。 */
function readLikeDialog(aoa) {
  const wb0 = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb0, XLSX.utils.aoa_to_sheet(aoa), "S1");
  const buf = XLSX.write(wb0, { type: "array", bookType: "xlsx" });
  const book = XLSX.read(buf, { type: "array", cellDates: true });
  const ws = book.Sheets[book.SheetNames[0]];
  return { ws, matrix: sheetToJson(ws) };
}

test("集成：日期/数字/false 走真 .xlsx 往返后的完整转换链", () => {
  // 真 .xlsx 的日期单元格读回是 Date —— 而不是 45296 这种序列号。
  // `type:"d"` 是 SheetJS 的日期单元格类型；数字格式的 Date 写下去也会被识别。
  // 这条钉「链路形状」：日期在真 .xlsx 里是 Date（而不是 45296 序列号），
  // 经转换链输出 ISO 形态字符串；**具体日期取值**由 xlsx-rows.test.mjs 的纯逻辑用例覆盖
  // （Excel 日期的序列号精度在本机时区下会让午夜附近落到前一天 —— SheetJS 已知行为）。
  const { ws, matrix } = readLikeDialog([
    ["id", "when", "qty", "flag"],
    [1, new Date(Date.UTC(2024, 5, 15)), 0, false],
    [2, new Date(Date.UTC(2024, 5, 15)), 12.5, true],
  ]);
  assert.ok(ws.B2 && ws.B2.t === "d", "日期在真 .xlsx 里读回应为 Date 单元格");
  assert.ok(matrix[1][1] instanceof Date, "sheet_to_json 给的是 Date");
  const conv = convertSheetToJson(matrix);
  assert.equal(conv.ok, true, conv.ok ? "" : conv.error);
  const rows = JSON.parse(conv.text);
  assert.equal(rows.length, 2);
  assert.match(rows[0].when, /^\d{4}-\d{2}-\d{2}/, "是 ISO 日期串，不是序列号");
  assert.deepEqual(
    rows.map(({ when, ...rest }) => rest),
    [
      { id: 1, qty: 0, flag: false },
      { id: 2, qty: 12.5, flag: true },
    ],
  );
});

test("集成：错误值单元格 → null，并计数（sheet_to_json 会丢掉它，靠 range 补数）", () => {
  const { ws, matrix } = readLikeDialog([
    ["id", "bad"],
    [1, { f: "NA()", t: "e", v: 0x2a, w: "#N/A" }],
    [2, "ok"],
  ]);
  assert.equal(countErrorCells(ws), 1, "range 里恰好一个错误单元格");
  // 前置：真错误单元格 (t:"e") 在 sheet_to_json 里变成 null（不带 {error:true} 标记）——
  // 矩阵本身**不携带错误信息**，计数只能由组件按 range 扫 `cell.t === "e"` 兜底。
  assert.equal(matrix[1][1], null, "错误单元格在矩阵里只是 null");
  assert.ok(ws.B2 && ws.B2.t === "e", "range 里能认出它");
  const conv = convertSheetToJson(matrix);
  assert.equal(conv.ok, true);
  // 纯逻辑只看矩阵：这里已看不到错误值（计数由组件走 countRangeErrorCells）
  assert.deepEqual(JSON.parse(conv.text), [
    { id: 1, bad: null },
    { id: 2, bad: "ok" },
  ]);
});

test("集成：空表头 → ok:false 指出列号（真 .xlsx 往返）", () => {
  const { matrix } = readLikeDialog([
    ["id", null, "name"],
    [1, "x", "a"],
  ]);
  const conv = convertSheetToJson(matrix);
  assert.equal(conv.ok, false);
  assert.match(conv.error, /第 2 列/);
});
