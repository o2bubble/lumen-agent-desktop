// ── 结果出图的纯逻辑 ────────────────────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/*.test.mjs
//
// 这些断言全部按 spec 的「零启发式三条规则」写：
//   · 数值判定是「全部可解析」而不是比例阈值
//   · 顺序 = 行顺序，不自动排序
//   · 饼图按标签合并（饼图本身要求的语义），柱/折线不合并

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  MAX_POINTS,
  MAX_PIE_SLICES,
  toNumber,
  labelOf,
  columnIsNumeric,
  numericColumns,
  defaultConfig,
  niceTicks,
  buildChartData,
} = require("./chart-data.cjs");

const cols = (...names) => names.map((name) => ({ name }));

// ── toNumber：与 sort-filter 同一套规则 ────────────────────────────
test("toNumber：数字、纯数字字符串、科学计数法都认；其它一律 null", () => {
  assert.equal(toNumber(12), 12);
  assert.equal(toNumber(0), 0);            // 0 不能被当成「空」
  assert.equal(toNumber(-3.5), -3.5);
  assert.equal(toNumber("12.5"), 12.5);
  assert.equal(toNumber(" 12.5 "), 12.5);
  assert.equal(toNumber("1e3"), 1000);
  assert.equal(toNumber("1E-3"), 0.001);
  assert.equal(toNumber("+7"), 7);
  assert.equal(toNumber(".5"), 0.5);
  for (const bad of ["", "  ", "abc", "12abc", "NaN", "Infinity", "0x10", null, undefined, {}, [], true]) {
    assert.equal(toNumber(bad), null, `应解析失败：${JSON.stringify(bad)}`);
  }
  assert.equal(toNumber(Number.NaN), null);
  assert.equal(toNumber(Number.POSITIVE_INFINITY), null);
});

// ── 数值判定：全部可解析，不是比例阈值 ─────────────────────────────
test("columnIsNumeric：前 50 行非空值全部可解析才算数值列（一个坏值就否掉）", () => {
  const rows = [[1], [2], [3]];
  assert.equal(columnIsNumeric(rows, 0), true);

  const withBad = [[1], [2], ["N/A"]];
  assert.equal(columnIsNumeric(withBad, 0), false, "99% 可解析也不是数值列 —— 规则是全部");

  const withNull = [[1], [null], [undefined], [3]];
  assert.equal(columnIsNumeric(withNull, 0), true, "空值不算坏值，跳过");

  const allNull = [[null], [undefined]];
  assert.equal(columnIsNumeric(allNull, 0), false, "全空不是数值列（没有可画的值）");

  // 只采样前 50 行：第 51 行的坏值不影响判定（这是**边界**，写下来以防有人改采样数）
  const long = Array.from({ length: 60 }, (_, i) => [i < 50 ? i : "bad"]);
  assert.equal(columnIsNumeric(long, 0), true);
});

test("numericColumns 与 defaultConfig：X 取第一个非数值列，Y 取数值列最多 3 个", () => {
  const columns = cols("name", "a", "b", "c", "d");
  const rows = [["x", 1, 2, 3, 4], ["y", 5, 6, 7, 8]];
  assert.deepEqual(numericColumns(columns, rows), ["a", "b", "c", "d"]);

  const cfg = defaultConfig(columns, rows);
  assert.equal(cfg.xColumn, "name");
  assert.deepEqual(cfg.yColumns, ["a", "b", "c"], "超过 3 个只取前 3 个");

  // 全是数值列 → X 取第一列，其余作 Y
  const allNum = cols("t", "v");
  const cfg2 = defaultConfig(allNum, [[1, 10], [2, 20]]);
  assert.equal(cfg2.xColumn, "t");
  assert.deepEqual(cfg2.yColumns, ["v"]);

  // 只有一列 → 没有 Y，界面要提示用户自己选
  const cfg3 = defaultConfig(cols("only"), [[1], [2]]);
  assert.equal(cfg3.xColumn, "only");
  assert.deepEqual(cfg3.yColumns, []);
});

// ── 刻度 ───────────────────────────────────────────────────────────
test("niceTicks：覆盖区间、步长是 1/2/5×10^n、退化区间不除零", () => {
  const t = niceTicks(0, 97);
  assert.ok(t.min <= 0 && t.max >= 97);
  assert.ok(t.ticks.length >= 3 && t.ticks.length <= 9, `刻度数 ${t.ticks.length}`);
  for (let i = 1; i < t.ticks.length; i++) assert.ok(t.ticks[i] > t.ticks[i - 1], "刻度必须递增");
  const step = t.ticks[1] - t.ticks[0];
  const mant = step / Math.pow(10, Math.floor(Math.log10(step)));
  assert.ok([1, 2, 5, 10].some((v) => Math.abs(mant - v) < 1e-9), `步长尾数应为 1/2/5/10，实得 ${mant}`);

  const flat = niceTicks(5, 5);
  assert.ok(flat.max > flat.min, "退化区间要撑开");
  assert.ok(flat.ticks.every((v) => Number.isFinite(v)));

  const neg = niceTicks(-30, -10);
  assert.ok(neg.min <= -30 && neg.max >= -10);

  const bad = niceTicks(Number.NaN, 5);
  assert.deepEqual(bad.ticks, [0, 1], "非法输入给一个不崩的默认");
});

// ── 柱/折线主路径 ──────────────────────────────────────────────────
test("柱状图：行顺序即绘制顺序，不自动排序；柱图基线含 0", () => {
  const columns = cols("name", "v");
  const rows = [["b", 30], ["a", 10], ["c", 20]];
  const d = buildChartData({ columns, rows, config: { type: "bar", xColumn: "name", yColumns: ["v"] } });

  assert.deepEqual(d.categories, ["b", "a", "c"], "顺序必须与行一致（用户自己用表头排序）");
  assert.deepEqual(d.series[0].values, [30, 10, 20]);
  assert.equal(d.series[0].name, "v");
  assert.ok(d.axis.min <= 0, "柱状图基线必须含 0，否则会夸大差异");
  assert.ok(d.axis.max >= 30);
  assert.equal(d.gaps, 0);
  assert.equal(d.truncatedRows, 0);
});

test("折线图：不强制含 0（按数据范围加边距）；断点保留 null 不丢行", () => {
  const columns = cols("t", "v");
  const rows = [["1", 1000], ["2", 1010], ["3", "可解析?"], ["4", 1020]];
  const d = buildChartData({ columns, rows, config: { type: "line", xColumn: "t", yColumns: ["v"] } });

  assert.deepEqual(d.series[0].values, [1000, 1010, null, 1020], "不可解析的值是断点，不是 0");
  assert.equal(d.gaps, 1, "只统计「非空但解析不了」的值");
  assert.ok(d.axis.max < 1100, `折线不该被 0 拉到 1000 以下的巨大范围，实得 max=${d.axis.max}`);
  assert.ok(d.axis.min < 1000 && d.axis.max > 1020, "数据范围要被覆盖且留边距");
  assert.ok(d.notes.some((n) => /断点/.test(n)), "断点必须说清楚");
});

test("NULL 值不算「解析失败」，也不计入 gaps", () => {
  const columns = cols("t", "v");
  const rows = [["1", null], ["2", undefined], ["3", 5]];
  const d = buildChartData({ columns, rows, config: { type: "bar", xColumn: "t", yColumns: ["v"] } });
  assert.deepEqual(d.series[0].values, [null, null, 5]);
  assert.equal(d.gaps, 0);
});

test("X 为 NULL 的行标签是「(空)」，不会被跳过", () => {
  const columns = cols("name", "v");
  const rows = [[null, 1], ["", 2]];
  const d = buildChartData({ columns, rows, config: { type: "bar", xColumn: "name", yColumns: ["v"] } });
  assert.deepEqual(d.categories, ["(空)", ""], "NULL → (空)；空串按原样（它可能是真实取值）");
});

test("多系列：每个 Y 列一条 series，值按列对齐", () => {
  const columns = cols("name", "a", "b");
  const rows = [["x", 1, 10], ["y", 2, 20]];
  const d = buildChartData({ columns, rows, config: { type: "bar", xColumn: "name", yColumns: ["a", "b"] } });
  assert.deepEqual(d.series.map((s) => s.name), ["a", "b"]);
  assert.deepEqual(d.series[1].values, [10, 20]);
});

// ── 上限与截断 ─────────────────────────────────────────────────────
test(`超过 ${MAX_POINTS} 行只画前 ${MAX_POINTS} 行，并说明截断`, () => {
  const columns = cols("t", "v");
  const rows = Array.from({ length: MAX_POINTS + 25 }, (_, i) => [String(i), i]);
  const d = buildChartData({ columns, rows, config: { type: "line", xColumn: "t", yColumns: ["v"] } });
  assert.equal(d.categories.length, MAX_POINTS);
  assert.equal(d.truncatedRows, 25);
  assert.ok(d.notes.some((n) => /只画了前/.test(n)), d.notes.join(" | "));
});

// ── 错误输入 ───────────────────────────────────────────────────────
test("缺列 / 没选 Y → 抛明确的错误（不能静默画空图）", () => {
  const columns = cols("a", "b");
  const rows = [[1, 2]];
  assert.throws(() => buildChartData({ columns, rows, config: { xColumn: "", yColumns: ["b"] } }), /请选择 X 轴列/);
  assert.throws(() => buildChartData({ columns, rows, config: { xColumn: "a", yColumns: [] } }), /至少选择一个 Y 轴列/);
  assert.throws(() => buildChartData({ columns, rows, config: { xColumn: "nope", yColumns: ["b"] } }), /没有名为「nope」的列/);
  assert.throws(() => buildChartData({ columns, rows, config: { xColumn: "a", yColumns: ["nope"] } }), /没有名为「nope」的列/);
});

test("全空/全非数值：给出说明而不是空坐标系", () => {
  const columns = cols("name", "v");
  const d = buildChartData({ columns, rows: [["a", null]], config: { type: "bar", xColumn: "name", yColumns: ["v"] } });
  assert.ok(d.notes.some((n) => /没有可画的数值/.test(n)));
  assert.ok(d.axis.max > d.axis.min, "轴范围仍然有效（渲染器不用特判）");
});

// ── 饼图 ───────────────────────────────────────────────────────────
test("饼图：按标签合并同名行（这是饼图语义），负值排除，超过 12 片合并「其他」", () => {
  const columns = cols("name", "v");
  const rows = [
    ["A", 10], ["B", 20], ["A", 5],       // A 合并成 15
    ["neg", -3],                           // 负值不计入
    ["bad", "x"],                          // 断点
  ];
  const d = buildChartData({ columns, rows, config: { type: "pie", xColumn: "name", yColumns: ["v"] } });
  assert.deepEqual(d.categories, ["B", "A"], "按值降序：B 20、A 15");
  assert.deepEqual(d.series[0].values, [20, 15]);
  assert.equal(d.pie.total, 35);
  assert.ok(d.notes.some((n) => /负值/.test(n)));
  assert.ok(d.notes.some((n) => /断点/.test(n)));

  // 15 片 → 前 12 + 其他（3 项）
  const manyRows = Array.from({ length: 15 }, (_, i) => [`item${i}`, 15 - i]);
  const big = buildChartData({
    columns: cols("name", "v"),
    rows: manyRows,
    config: { type: "pie", xColumn: "name", yColumns: ["v"] },
  });
  assert.equal(big.categories.length, MAX_PIE_SLICES + 1);
  assert.match(big.categories[MAX_PIE_SLICES], /其他（3 项）/);
  assert.equal(big.pie.pieOther.count, 3);
  assert.equal(big.pie.total, manyRows.reduce((n, r) => n + r[1], 0), "合并不能丢总量");
});

test("饼图只取第一个 Y 列（多选也只画一个）", () => {
  const columns = cols("name", "a", "b");
  const rows = [["x", 1, 100], ["y", 2, 200]];
  const d = buildChartData({ columns, rows, config: { type: "pie", xColumn: "name", yColumns: ["a", "b"] } });
  assert.equal(d.series.length, 1);
  assert.equal(d.series[0].name, "a");
});

test("饼图全为 0 / 全负：明确说明，不给 NaN 角度", () => {
  const columns = cols("name", "v");
  const zero = buildChartData({ columns, rows: [["a", 0], ["b", 0]], config: { type: "pie", xColumn: "name", yColumns: ["v"] } });
  assert.deepEqual(zero.pie.slices, []);
  assert.ok(zero.notes.some((n) => /没有可用于占比/.test(n)));

  const neg = buildChartData({ columns, rows: [["a", -5]], config: { type: "pie", xColumn: "name", yColumns: ["v"] } });
  assert.deepEqual(neg.pie.slices, []);
  assert.ok(neg.notes.some((n) => /负值/.test(n)));
});

test("未知图表类型按柱状图处理（不抛错也不画空白）", () => {
  const columns = cols("name", "v");
  const d = buildChartData({ columns, rows: [["a", 1]], config: { type: "donut", xColumn: "name", yColumns: ["v"] } });
  assert.ok(Array.isArray(d.series) && d.series.length === 1);
  assert.equal(d.pie, undefined, "当柱图处理，不应产生饼图数据");
});
