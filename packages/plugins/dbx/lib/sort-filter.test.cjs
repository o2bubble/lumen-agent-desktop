// ── 结果集排序与过滤（作用在服务端缓存上）──
//
// 运行: cd packages/plugins/dbx && node --test lib/

const test = require("node:test");
const assert = require("node:assert");
const { applySort, applyFilters, applyQueryView } = require("./sort-filter.cjs");

const cols = [
  { name: "id", type: "int" },
  { name: "name", type: "text" },
  { name: "score", type: "text" },
];

test("数值排序：'10' 排在 '9' 之后（不是字典序）", () => {
  const rows = [["a", "x", "10"], ["b", "x", "9"], ["c", "x", "2"]];
  const out = applySort(rows, cols, [{ col: 2, dir: "asc" }]);
  assert.deepStrictEqual(out.map((r) => r[0]), ["c", "b", "a"]);
});

const ids = (rows) => rows.map((r) => r[0]);

test("NULL 在升序和降序里都排末尾", () => {
  const rows = [["a", "x", null], ["b", "x", "3"], ["c", "x", "7"], ["d", "x", null]];
  assert.deepStrictEqual(ids(applySort(rows, cols, [{ col: 2, dir: "asc" }])), ["b", "c", "a", "d"]);
  assert.deepStrictEqual(ids(applySort(rows, cols, [{ col: 2, dir: "desc" }])), ["c", "b", "a", "d"]);
});

test("ISO 时间字符串按时间顺序排序", () => {
  const rows = [
    ["a", "2026-03-01T10:00:00Z", "1"],
    ["b", "2025-12-31T23:59:59Z", "1"],
    ["c", "2026-03-01T09:00:00Z", "1"],
  ];
  assert.deepStrictEqual(ids(applySort(rows, cols, [{ col: 1, dir: "asc" }])), ["b", "c", "a"]);
});

test("降序数值：'10' 仍在 '9' 之前", () => {
  const rows = [["a", "x", "9"], ["b", "x", "10"], ["c", "x", "2"]];
  assert.deepStrictEqual(ids(applySort(rows, cols, [{ col: 2, dir: "desc" }])), ["b", "a", "c"]);
});

test("多列排序：第一列相等时看第二列", () => {
  const c2 = [{ name: "g" }, { name: "n" }, { name: "k" }];
  const rows = [["a", "a", "2"], ["b", "a", "1"], ["c", "b", "5"], ["d", "b", "3"]];
  const out = applySort(rows, c2, [{ col: 1, dir: "asc" }, { col: 2, dir: "asc" }]);
  assert.deepStrictEqual(ids(out), ["b", "a", "d", "c"]);
});

test("排序列索引越界 → 跳过该条件，其余条件仍生效", () => {
  const c2 = [{ name: "g" }, { name: "n" }, { name: "k" }];
  const rows = [["a", "x", "2"], ["b", "x", "1"], ["c", "y", "5"], ["d", "y", "3"]];
  const out = applySort(rows, c2, [{ col: 99, dir: "desc" }, { col: 2, dir: "asc" }]);
  assert.deepStrictEqual(ids(out), ["b", "a", "d", "c"]);
});

test("不修改入参数组", () => {
  const rows = [["a", "x", "10"], ["b", "x", "9"]];
  const snapshot = JSON.stringify(rows);
  const out = applySort(rows, cols, [{ col: 2, dir: "asc" }]);
  assert.notStrictEqual(out, rows);
  assert.strictEqual(JSON.stringify(rows), snapshot);
});

// ── 过滤 ──

test("eq：null 只等于 null，不等于空字符串", () => {
  const rows = [["a", "x", null], ["b", "x", ""], ["c", "x", "x"]];
  // 空字符串不能匹配 NULL
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 2, op: "eq", value: "" }])), ["b"]);
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 2, op: "eq", value: null }])), ["a"]);
});

test("ne 与 eq 互补（含 NULL 情形）", () => {
  const rows = [["a", "x", null], ["b", "x", ""], ["c", "x", "x"]];
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 2, op: "ne", value: null }])), ["b", "c"]);
});

test("contains 大小写不敏感", () => {
  const rows = [["a", "Alice", "1"], ["b", "bob", "1"], ["c", "ALICIA", "1"]];
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 1, op: "contains", value: "ali" }])), ["a", "c"]);
});

test("startsWith 大小写不敏感", () => {
  const rows = [["a", "Alice", "1"], ["b", "bob", "1"], ["c", "al", "1"]];
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 1, op: "startsWith", value: "AL" }])), ["a", "c"]);
});

test("gt/gte/lt/lte 按数值比较", () => {
  const rows = [["a", "x", "9"], ["b", "x", "10"], ["c", "x", "2"]];
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 2, op: "gt", value: 9 }])), ["b"]);
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 2, op: "gte", value: 9 }])), ["a", "b"]);
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 2, op: "lt", value: 9 }])), ["c"]);
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 2, op: "lte", value: 9 }])), ["a", "c"]);
});

test("gt 遇到非数字值返回 false，不抛错", () => {
  const rows = [["a", "x", "abc"], ["b", "x", "5"], ["c", "x", null]];
  const out = applyFilters(rows, cols, [{ col: 2, op: "gt", value: 1 }]);
  assert.deepStrictEqual(ids(out), ["b"]);
});

test("gt 当阈值本身是 null 时返回 false", () => {
  const rows = [["a", "x", "5"]];
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 2, op: "gt", value: null }])), []);
});

test("isNull / isNotNull", () => {
  const rows = [["a", "x", null], ["b", "x", ""], ["c", "x", "1"]];
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 2, op: "isNull" }])), ["a"]);
  assert.deepStrictEqual(ids(applyFilters(rows, cols, [{ col: 2, op: "isNotNull" }])), ["b", "c"]);
});

test("多条件过滤是 AND 关系", () => {
  const rows = [["a", "Alice", "5"], ["b", "Bob", "5"], ["c", "al", "1"]];
  const out = applyFilters(rows, cols, [
    { col: 1, op: "contains", value: "al" },
    { col: 2, op: "gt", value: 3 },
  ]);
  assert.deepStrictEqual(ids(out), ["a"]);
});

test("过滤列索引越界 → 跳过该条件（而非全部不匹配）", () => {
  const rows = [["a", "x", "5"], ["b", "x", "1"]];
  const out = applyFilters(rows, cols, [
    { col: 99, op: "eq", value: "whatever" },
    { col: 2, op: "gt", value: 3 },
  ]);
  assert.deepStrictEqual(ids(out), ["a"]);
});

test("未知操作符 → 跳过该条件", () => {
  const rows = [["a", "x", "5"], ["b", "x", "1"]];
  assert.strictEqual(applyFilters(rows, cols, [{ col: 2, op: "wat", value: 1 }]).length, 2);
});

test("过滤不修改入参数组", () => {
  const rows = [["a", "x", "10"], ["b", "x", "9"]];
  const snapshot = JSON.stringify(rows);
  const out = applyFilters(rows, cols, [{ col: 2, op: "gt", value: 9 }]);
  assert.notStrictEqual(out, rows);
  assert.strictEqual(JSON.stringify(rows), snapshot);
});

// ── 组合：先过滤后排序 ──

test("applyQueryView 先过滤后排序", () => {
  const rows = [["a", "x", "10"], ["b", "x", "9"], ["c", "y", "5"], ["d", "x", "2"]];
  const out = applyQueryView(rows, cols, {
    filters: [{ col: 1, op: "eq", value: "x" }],
    sort: [{ col: 2, dir: "asc" }],
  });
  assert.deepStrictEqual(ids(out), ["d", "b", "a"]);
});

test("applyQueryView 空条件 → 返回等价新数组，不改入参", () => {
  const rows = [["a", "x", "10"], ["b", "x", "9"]];
  const out = applyQueryView(rows, cols, {});
  assert.deepStrictEqual(out, rows);
  assert.notStrictEqual(out, rows);
});

test("applyQueryView 过滤掉所有行 → 空数组", () => {
  const rows = [["a", "x", "10"]];
  assert.deepStrictEqual(applyQueryView(rows, cols, { filters: [{ col: 2, op: "gt", value: 100 }] }), []);
});

test("某行比列定义短 → 该格按缺值处理，不按「跳过条件」放行", () => {
  // 条件指向的列在数据里普遍存在，但 c 行短了一截：不应因为「这行没这格」就无条件匹配。
  const rows = [["a", "x", "5"], ["b", "x", "1"], ["c", "x"]];
  const out = applyFilters(rows, cols, [{ col: 2, op: "isNotNull" }]);
  assert.deepStrictEqual(ids(out), ["a", "b"]);
});

test("过滤条件列既超出列定义、也不被任何行包含 → 视为无效条件跳过", () => {
  const rows = [["a", "x", "5"], ["b", "x", "1"]];
  const out = applyFilters(rows, cols, [{ col: 99, op: "eq", value: "nope" }]);
  assert.deepStrictEqual(ids(out), ["a", "b"]);
});

// 注：applyQueryView 的「先过滤后排序」，在本模块的可观察输出上不可区分
// （过滤是逐行谓词、排序只依赖格值，两者交换不改变结果集与顺序；
//  且 sort 的 specs 是按表格副本排序、不会改动入参）。当初采用这个顺序是性能考虑。
