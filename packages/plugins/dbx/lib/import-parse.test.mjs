// ── 导入解析：CSV / JSON → 行数组，列映射，类型转换（纯逻辑，零依赖）──
//
// 运行: cd packages/plugins/dbx && node --test lib/import-parse.test.mjs
//
// ## 为什么这层单独钉死
//
// 导入是「批量写库」：一次错位就是成百上千行写到错的列里，事后无法归因。
// 两个最容易犯的静默错：
//   1. **BOM**：导出（04 号票）刚给 CSV 加了 BOM，用户把自己导出的文件再导回来时，
//      不剥 BOM 第一列列名就是 `\ufeffid` —— 按名字映射只会静默对不上；
//   2. **按位置映射**：文件列顺序一变就整列错位，且不报错。
//
// 所有期望值按 ticket 07 的表格手写，不调用被测函数重算。

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  parseCsv,
  parseJson,
  mapColumns,
  convertRows,
} = require("./import-parse.cjs");

// ── CSV ──

test("CSV: 引号内含逗号、换行与 \"\" 转义", () => {
  const text = 'id,name,note\n1,"a,b","line1\nline2"\n2,"say ""hi""",x\n';
  const { headers, rows, errors } = parseCsv(text);
  assert.deepStrictEqual(headers, ["id", "name", "note"]);
  assert.deepStrictEqual(rows, [
    ["1", "a,b", "line1\nline2"],
    ["2", 'say "hi"', "x"],
  ]);
  assert.deepStrictEqual(errors, []);
});

test("CSV: 认 CRLF 与 LF", () => {
  const crlf = parseCsv("a,b\r\n1,2\r\n3,4\r\n");
  assert.deepStrictEqual(crlf.headers, ["a", "b"]);
  assert.deepStrictEqual(crlf.rows, [
    ["1", "2"],
    ["3", "4"],
  ]);
  assert.deepStrictEqual(crlf.errors, []);

  const lf = parseCsv("a,b\n1,2\n");
  assert.deepStrictEqual(lf.rows, [["1", "2"]]);
});

test("CSV: 剥离 BOM（首列名不是 \\ufeffid）", () => {
  const { headers, rows } = parseCsv("\ufeffid,name\n1,x\n");
  assert.deepStrictEqual(headers, ["id", "name"]);
  assert.strictEqual(headers[0], "id");
  assert.deepStrictEqual(rows, [["1", "x"]]);
});

test("CSV: 列数不齐的行进 errors，行号从 1 起（数据行，不含表头）", () => {
  const text = "a,b,c\n1,2,3\n4,5\n6,7,8,9\n";
  const { rows, errors } = parseCsv(text);
  assert.deepStrictEqual(rows, [["1", "2", "3"]]);
  assert.strictEqual(errors.length, 2);
  // 不合法的行不静默补空，也不进 rows
  assert.match(errors[0], /第 2 行/); // 缺一列
  assert.match(errors[1], /第 3 行/); // 多一列
});

test("CSV: 空文本给空头与空行", () => {
  const { headers, rows } = parseCsv("");
  assert.deepStrictEqual(headers, []);
  assert.deepStrictEqual(rows, []);
});

// ── JSON ──

test("JSON: 对象数组，列名取键并集（首次出现顺序）", () => {
  const { headers, rows, errors } = parseJson(
    JSON.stringify([
      { id: 1, name: "a" },
      { name: "b", age: 20 },
    ]),
  );
  assert.deepStrictEqual(headers, ["id", "name", "age"]);
  assert.deepStrictEqual(rows, [
    [1, "a", undefined],
    [undefined, "b", 20],
  ]);
  assert.deepStrictEqual(errors, []);
});

test("JSON: 单个对象 / 嵌套 / 解析失败 → errors 说明，不猜", () => {
  assert.ok(parseJson('{"id":1}').errors.length > 0);
  assert.ok(parseJson("[[1,2]]").errors.length > 0);
  assert.ok(parseJson("not json").errors.length > 0);
});

// ── 列映射 ──

const target = [
  { name: "id", type: "int" },
  { name: "name", type: "varchar(50)" },
  { name: "active", type: "bool" },
];

test("列映射: trim + 小写后比较，位置不同仍按名对上", () => {
  const { mapping, unmappedFileColumns, missingRequired } = mapColumns({
    headers: [" Active ", "ID", "name"],
    targetColumns: target,
  });
  // 文件第 0 列 Active -> 目标 active；第 1 列 ID -> id；第 2 列 name -> name
  assert.deepStrictEqual(mapping, ["active", "id", "name"]);
  assert.deepStrictEqual(unmappedFileColumns, []);
  assert.deepStrictEqual(missingRequired, []);
});

test("列映射: 多出来的文件列列出，缺的目标列保持 null", () => {
  const { mapping, unmappedFileColumns } = mapColumns({
    headers: ["id", "extra", "name"],
    targetColumns: target,
  });
  assert.deepStrictEqual(mapping, ["id", null, "name"]);
  assert.deepStrictEqual(unmappedFileColumns, ["extra"]);
});

test("列映射: 表里有、文件里没有的列记为 missing", () => {
  const { mapping, missingRequired } = mapColumns({
    headers: ["id", "name"],
    targetColumns: target,
  });
  assert.deepStrictEqual(mapping, ["id", "name"]);
  assert.deepStrictEqual(missingRequired, ["active"]);
});

// ── 类型转换 ──

const convTarget = [
  { name: "id", type: "int" },
  { name: "price", type: "decimal(10,2)" },
  { name: "active", type: "boolean" },
  { name: "label", type: "varchar(20)" },
];

const convMapping = ["id", "price", "active", "label"];

test("类型转换: int / decimal / bool 成功", () => {
  const { rows, failures } = convertRows({
    rows: [["42", "3.14", "true", "hi"]],
    mapping: convMapping,
    targetColumns: convTarget,
  });
  assert.deepStrictEqual(rows, [[42, 3.14, true, "hi"]]);
  assert.deepStrictEqual(failures, []);
});

test("类型转换: 0/1/false 都转成 boolean", () => {
  const { rows } = convertRows({
    rows: [
      ["1", "1", "0", "a"],
      ["2", "2", "false", "b"],
      ["3", "3", "1", "c"],
      ["4", "4", "true", "d"],
    ],
    mapping: convMapping,
    targetColumns: convTarget,
  });
  assert.deepStrictEqual(rows, [
    [1, 1, false, "a"],
    [2, 2, false, "b"],
    [3, 3, true, "c"],
    [4, 4, true, "d"],
  ]);
});

test("类型转换: 失败逐条记行号/列名/原值/原因，不跳过", () => {
  const { rows, failures } = convertRows({
    rows: [
      ["1", "1.5", "true", "ok"],
      ["abc", "1.5", "true", "bad-int"],
      ["2", "xyz", "maybe", "bad-num-bool"],
    ],
    mapping: convMapping,
    targetColumns: convTarget,
  });
  assert.strictEqual(rows.length, 3);
  assert.strictEqual(failures.length, 3);
  assert.deepStrictEqual(failures[0], {
    row: 2,
    column: "id",
    value: "abc",
    reason: failures[0].reason,
  });
  assert.strictEqual(failures[1].row, 3);
  assert.strictEqual(failures[1].column, "price");
  assert.strictEqual(failures[1].value, "xyz");
  assert.strictEqual(failures[2].column, "active");
  assert.strictEqual(failures[2].value, "maybe");
});

test("类型转换: 空字符串 → null", () => {
  const { rows, failures } = convertRows({
    rows: [["", "", "", ""]],
    mapping: convMapping,
    targetColumns: convTarget,
  });
  assert.deepStrictEqual(rows, [[null, null, null, null]]);
  assert.deepStrictEqual(failures, []);
});

test("类型转换: mapping 为 null 的位置填 null", () => {
  const { rows } = convertRows({
    rows: [["1", "extra", "2.5", "1", "x"]],
    mapping: ["id", null, "price", "active", "label"],
    targetColumns: convTarget,
  });
  // extra（null）被丢弃，行按目标列顺序摊开
  assert.deepStrictEqual(rows, [[1, 2.5, true, "x"]]);
});
