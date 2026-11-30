// ── 结果出图的纯逻辑（零依赖，UI 与测试共用）──
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/*.test.mjs
//
// ## 三条零启发式规则（spec「图表的形状由用户定，不由程序猜」）
//
// 1. X 列默认第一个非数值列（没有就第一列）
// 2. Y 列默认所有数值列，最多 3 个
// 3. **绘制顺序 = 结果表的行顺序**。不自动排序、不抽样。
//    想按某列排就点表头 —— 表格与图表读同一份缓存、同一套排序过滤。
//
// ## 数值判定用规则而不是阈值
//
// 一个列是数值列 ⇔ 前 50 行的**非空值全部**可解析为数字，且至少有一个非空值。
// 故意不用「80% 算数值」这类阈值：同样的数据换个样本结果就变，
// 用户无法预测为什么这一列不出现（feedback_predictable_over_smart）。
//
// 解析规则与 lib/sort-filter.cjs 的 toNumber 一致（`"12.5"`、`"1e3"` 都认）。
// 那是服务端 lib，UI 引不到同构建单元，所以这里复制**规则**而不是实现 ——
// 两边一致性由各自的测试用同一组字符串钉住。

"use strict";

/** 一行最多画多少个点。超过就截断并在 notes 里说清楚。 */
const MAX_POINTS = 200;
/** 默认 Y 列上限（再多曲线就没法看了）。 */
const MAX_SERIES = 3;
/** 饼图最多几片，其余合并成「其他」。 */
const MAX_PIE_SLICES = 12;
/** 数值判定的采样行数。 */
const SAMPLE_ROWS = 50;
const EMPTY_LABEL = "(空)";

const NUMERIC_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** 与 sort-filter.cjs 同规则：数字 / 纯数字字符串 → 有限数，否则 null。 */
function toNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && NUMERIC_RE.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function labelOf(v) {
  if (v === null || v === undefined) return EMPTY_LABEL;
  return String(v);
}

function columnIndex(columns, name) {
  const idx = (columns || []).findIndex((c) => c && c.name === name);
  if (idx < 0) throw new Error(`没有名为「${name}」的列`);
  return idx;
}

/**
 * 某列是不是数值列。规则见文件头：前 50 行非空值全部可解析、且至少一个非空。
 * 行比列短按缺失处理（跳过），不臆造值。
 */
function columnIsNumeric(rows, idx) {
  let seen = 0;
  for (let i = 0; i < rows.length && i < SAMPLE_ROWS; i++) {
    const row = rows[i];
    const v = Array.isArray(row) ? row[idx] : undefined;
    if (v === null || v === undefined) continue;
    seen++;
    if (toNumber(v) === null) return false;
  }
  return seen > 0;
}

function numericColumns(columns, rows) {
  const out = [];
  (columns || []).forEach((c, i) => {
    if (columnIsNumeric(rows, i)) out.push(c.name);
  });
  return out;
}

/**
 * 默认图表配置：X 取第一个**非**数值列，Y 取所有数值列（最多 3 个）。
 *
 * 全是数值列时 X 取第一列 —— 这样「时间 + 两个指标」的表默认画成
 * 折线，而「名字 + 一列数字」默认画成柱状图。
 */
function defaultConfig(columns, rows) {
  const cols = (columns || []).map((c) => c.name);
  if (cols.length === 0) return { type: "bar", xColumn: "", yColumns: [] };
  const numeric = new Set(numericColumns(columns, rows));
  const firstNonNumeric = cols.find((name) => !numeric.has(name));
  const xColumn = firstNonNumeric ?? cols[0];
  const yColumns = cols.filter((name) => numeric.has(name) && name !== xColumn).slice(0, MAX_SERIES);
  // 只有一列（它就是 X）：没有可画的 Y，让界面提示用户自己选
  return { type: "bar", xColumn, yColumns };
}

/**
 * 坐标轴的「好看刻度」：步长取 1/2/5 × 10^n，覆盖 [min, max]，约 count 段。
 * 退化区间（min === max）往外撑 ±1，避免除零。
 */
function niceTicks(min, max, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1, ticks: [0, 1] };
  if (min === max) {
    const pad = Math.abs(min) > 0 ? Math.abs(min) * 0.5 : 1;
    min -= pad;
    max += pad;
  }
  const span = max - min;
  const rawStep = span / Math.max(1, count - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;

  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  // 浮点累加会漂（0.1+0.2），用乘法定位；四舍五入到 step 的精度
  const digits = Math.max(0, -Math.floor(Math.log10(step)) + 2);
  for (let i = 0; lo + i * step <= hi + step * 1e-9; i++) {
    ticks.push(Number((lo + i * step).toFixed(Math.min(12, digits))));
    if (i > 1000) break; // 防呆：步长算错时不至于把界面卡死
  }
  return { min: lo, max: hi, ticks };
}

/**
 * 组装图表数据。
 *
 * @param {{columns: {name:string}[], rows: unknown[][], config: {type:string,xColumn:string,yColumns:string[]}}} input
 * @returns 见 ui/src/types/chart.ts
 */
function buildChartData({ columns, rows, config } = {}) {
  const cols = Array.isArray(columns) ? columns : [];
  const data = Array.isArray(rows) ? rows : [];
  const cfg = config || {};
  const type = cfg.type === "line" || cfg.type === "pie" ? cfg.type : "bar";
  if (!cfg.xColumn) throw new Error("请选择 X 轴列");
  const xi = columnIndex(cols, cfg.xColumn);

  let yNames = Array.isArray(cfg.yColumns) ? cfg.yColumns.filter(Boolean) : [];
  if (type === "pie") yNames = yNames.slice(0, 1); // 饼图只有一个值维度
  if (yNames.length === 0) throw new Error("请至少选择一个 Y 轴列");
  const yIdx = yNames.map((name) => columnIndex(cols, name));

  const notes = [];
  const shown = data.slice(0, MAX_POINTS);
  const truncatedRows = data.length - shown.length;
  if (truncatedRows > 0) {
    notes.push(`只画了前 ${MAX_POINTS} 行（共 ${data.length} 行），其余未显示`);
  }

  const categories = shown.map((row) => labelOf(Array.isArray(row) ? row[xi] : undefined));
  const rawX = shown.map((row) => (Array.isArray(row) ? row[xi] : undefined));

  let gaps = 0;
  const series = yNames.map((name, si) => {
    const values = shown.map((row) => {
      const raw = Array.isArray(row) ? row[yIdx[si]] : undefined;
      const n = toNumber(raw);
      if (n === null && raw !== null && raw !== undefined) gaps++;
      return n;
    });
    return { name, values };
  });
  if (gaps > 0) notes.push(`${gaps} 个值不是数字，画成断点`);

  // ── 饼图：按标签合并同名行（这是饼图本身要求的语义，不是「聚合查询」）──
  if (type === "pie") {
    const byLabel = new Map();
    let negatives = 0;
    let order = 0;
    for (let i = 0; i < categories.length; i++) {
      const v = series[0].values[i];
      if (v === null) continue;
      if (v < 0) {
        negatives++;
        continue;
      }
      const label = categories[i];
      const cur = byLabel.get(label);
      if (cur) cur.value += v;
      else byLabel.set(label, { label, value: v, order: order++ });
    }
    if (negatives > 0) notes.push(`${negatives} 个负值不计入占比`);

    const all = [...byLabel.values()];
    const total = all.reduce((n, x) => n + x.value, 0);
    if (total <= 0) {
      return {
        categories: [],
        rawX: [],
        series: [{ name: series[0].name, values: [] }],
        axis: niceTicks(0, 1),
        truncatedRows,
        gaps,
        notes: notes.concat("没有可用于占比的非负数值"),
        pie: { slices: [], total: 0 },
      };
    }

    const sorted = all.slice().sort((a, b) => b.value - a.value || a.order - b.order);
    const kept = sorted.slice(0, MAX_PIE_SLICES);
    const rest = sorted.slice(MAX_PIE_SLICES);
    let pieOther;
    if (rest.length > 0) {
      const sum = rest.reduce((n, x) => n + x.value, 0);
      kept.push({ label: `其他（${rest.length} 项）`, value: sum, order: Number.MAX_SAFE_INTEGER });
      pieOther = { count: rest.length, sum };
      notes.push(`${rest.length} 个小项被合并成「其他」`);
    }
    return {
      categories: kept.map((s) => s.label),
      rawX: kept.map((s) => s.label),
      series: [{ name: series[0].name, values: kept.map((s) => s.value) }],
      axis: niceTicks(0, total),
      truncatedRows,
      gaps,
      notes,
      pie: { slices: kept.map((s) => ({ label: s.label, value: s.value })), total, ...(pieOther ? { pieOther } : {}) },
    };
  }

  // ── 柱/折线：所有 Y 值的一个范围 ──
  let lo = Infinity;
  let hi = -Infinity;
  let any = false;
  for (const s of series) {
    for (const v of s.values) {
      if (v === null) continue;
      any = true;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  if (!any) {
    notes.push("没有可画的数值");
    lo = 0;
    hi = 1;
  }
  // 柱状图从 0 起（不截断基线会夸大差异）；折线按数据范围，不强制含 0
  if (type === "bar") {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  } else if (any) {
    const pad = (hi - lo) * 0.05 || Math.abs(hi) * 0.05 || 1;
    lo -= pad;
    hi += pad;
  }

  return {
    categories,
    rawX,
    series,
    axis: niceTicks(lo, hi),
    truncatedRows,
    gaps,
    notes,
  };
}

module.exports = {
  MAX_POINTS,
  MAX_SERIES,
  MAX_PIE_SLICES,
  EMPTY_LABEL,
  toNumber,
  labelOf,
  columnIsNumeric,
  numericColumns,
  defaultConfig,
  niceTicks,
  buildChartData,
};
