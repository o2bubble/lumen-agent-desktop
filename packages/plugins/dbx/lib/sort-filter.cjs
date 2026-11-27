// ── 结果集排序与过滤（纯逻辑，作用在服务端缓存上）──
//
// rows 是值数组的数组（不是对象），columns 是 [{ name, type }]。
// 排序 / 过滤都只作用于「已取回的结果集」，不是重新查库。

"use strict";

const NUMERIC_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function toNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && NUMERIC_RE.test(v.trim()) && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// 两边都能解析为数字 → 数值比；否则按字符串（ISO 时间因此可有序）。
function compareValues(a, b) {
  const na = toNumber(a);
  const nb = toNumber(b);
  if (na !== null && nb !== null) return na - nb;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function isEmptyValue(v) {
  return v === null || v === undefined;
}

/**
 * 把条件里的列引用解析成列索引。
 *
 * 两种写法**必须都认**：
 *   · `col: 2`       索引（内部/紧凑）
 *   · `column: "n"`  列名（HTTP 接口与面板用的）
 *
 * 早先只认 `col`，而接口传的是 `column`，于是条件被静默过滤成空数组 ——
 * 排序过滤看起来「什么都没发生」。这种不报错的功能失效最难查，
 * 所以「给了列名却找不到」要抛错，而不是当作无此条件。
 */
function resolveColIndex(spec, columns) {
  if (!spec) return null;
  const cols = columns || [];
  if (Number.isInteger(spec.col) && spec.col >= 0 && spec.col < cols.length) {
    return spec.col;
  }
  if (typeof spec.column === "string") {
    const idx = cols.findIndex((c) => c && c.name === spec.column);
    if (idx >= 0) return idx;
    throw new Error(`没有名为「${spec.column}」的列`);
  }
  return null;
}

function applySort(rows, columns, sort) {
  if (!Array.isArray(rows)) return [];
  if (!Array.isArray(sort) || sort.length === 0) return rows.slice();

  const specs = sort
    .map((s) => {
      const col = resolveColIndex(s, columns);
      return col === null ? null : { col, dir: s.dir === "desc" ? "desc" : "asc" };
    })
    .filter(Boolean);
  if (specs.length === 0) return rows.slice();

  // 稳定排序：JS 的 Array#sort 在 V8 上稳定。
  return rows.slice().sort((r1, r2) => {
    for (const { col, dir } of specs) {
      const desc = String(dir).toLowerCase() === "desc";
      const a = r1[col];
      const b = r2[col];
      // NULL 恒排末尾（升降序都一样）。
      const aNull = isEmptyValue(a);
      const bNull = isEmptyValue(b);
      if (aNull && bNull) continue;
      if (aNull) return 1;
      if (bNull) return -1;
      let c = compareValues(a, b);
      if (c === 0) continue;
      if (desc) c = -c;
      return c;
    }
    return 0;
  });
}

// 严格比较：null 只等于 null（不等于空字符串）；类型也要一致。
function strictEq(a, b) {
  const an = isEmptyValue(a);
  const bn = isEmptyValue(b);
  if (an || bn) return an && bn;
  return a === b;
}

function toText(v) {
  return v === null || v === undefined ? "" : String(v);
}

function matchOne(value, op, expected) {
  switch (op) {
    case "eq":
      return strictEq(value, expected);
    case "ne":
      return !strictEq(value, expected);
    case "contains":
      return value !== null && value !== undefined
        ? toText(value).toLowerCase().includes(toText(expected).toLowerCase())
        : false;
    case "startsWith":
      return value !== null && value !== undefined
        ? toText(value).toLowerCase().startsWith(toText(expected).toLowerCase())
        : false;
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const a = toNumber(value);
      const b = toNumber(expected);
      if (a === null || b === null) return false;
      if (op === "gt") return a > b;
      if (op === "gte") return a >= b;
      if (op === "lt") return a < b;
      return a <= b;
    }
    case "isNull":
      return isEmptyValue(value);
    case "isNotNull":
      return !isEmptyValue(value);
    default:
      return undefined; // 未知操作符 → 由调用方跳过
  }
}

function applyFilters(rows, columns, filters) {
  if (!Array.isArray(rows)) return [];
  if (!Array.isArray(filters) || filters.length === 0) return rows.slice();

  const colCount = (columns || []).length;
  const valid = filters
    .map((f) => {
      if (!f) return null;
      const col = resolveColIndex(f, columns);
      if (col === null || col >= colCount) return null;
      // 行可能比 columns 短（数据已变）：只要有一行够长就认这个条件，
      // 不按行回退 —— 否则同一条件会时灵时不灵。
      for (const row of rows) {
        if (Array.isArray(row) && col < row.length) return { ...f, col };
      }
      return null;
    })
    .filter(Boolean);
  if (valid.length === 0) return rows.slice();

  return rows.filter((row) => {
    for (const f of valid) {
      // 该行比列定义短：视作缺值（null），不按「跳过」处理。
      const value = Array.isArray(row) && f.col < row.length ? row[f.col] : null;
      const r = matchOne(value, f.op, f.value);
      if (r === undefined) continue; // 未知操作符：跳过
      if (!r) return false;
    }
    return true;
  });
}

function applyQueryView(rows, columns, { sort, filters } = {}) {
  // 先过滤后排序：过滤缩小集合，排序只处理剩下的行。
  return applySort(applyFilters(rows, columns, filters), columns, sort);
}

module.exports = { applySort, applyFilters, applyQueryView };
