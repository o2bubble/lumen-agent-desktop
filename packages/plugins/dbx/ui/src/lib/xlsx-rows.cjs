"use strict";
// Excel(.xlsx) → 对象数组 的纯逻辑（无 React、无 SheetJS、无 IO）。
//
// 为什么单拎出来：单元格归一化（日期/数字 0/布尔 false/错误值）与表头校验
// 都有「差一点就当空值丢掉 / 列名对不上」的静默错法，必须在单元层面钉住。
// 本文件**不 require xlsx** —— 行列→对象这一层与 SheetJS 解耦，测试见 xlsx-rows.test.mjs。

/** Excel 错误码（SheetJS 在 cell.t === "e" 时报这些字符串，或通过 { error:true } 包装）。 */
const EXCEL_ERROR_CODES = new Set(["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NULL!", "#NUM!"]);

function pad2(n) {
  return String(n).padStart(2, "0");
}

/**
 * 单元格归一化。
 *   · Date → "YYYY-MM-DD"；时分秒非零 → "YYYY-MM-DDTHH:mm:ss"（本地时间，不做时区换算）
 *   · number / boolean / string 原样（0、false、"" 是数据，不是空值）
 *   · null / undefined / 错误值 → null
 * @param {unknown} v
 * @returns {string | number | boolean | null}
 */
function normalizeCellValue(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    const d = `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}`;
    if (v.getHours() === 0 && v.getMinutes() === 0 && v.getSeconds() === 0) return d;
    return `${d}T${pad2(v.getHours())}:${pad2(v.getMinutes())}:${pad2(v.getSeconds())}`;
  }
  if (isErrorCell(v)) return null;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "string") return v;
  return null;
}

/**
 * 是否错误单元格：SheetJS `cell.t === "e"` 的值（形如 `{ error: true, ... }`），
 * 或调用方直接给错误码字符串（`#N/A` 等）。约定见 normalizeCellValue 的注释。
 * @param {unknown} v
 * @returns {boolean}
 */
function isErrorCell(v) {
  if (v !== null && typeof v === "object" && /**
   * @type {{error?: unknown}}
   */ (v).error === true) return true;
  return typeof v === "string" && EXCEL_ERROR_CODES.has(v);
}

/** 与服务端一致的导入上限：SQL 脚本字节上限 8 MB（server.cjs IMPORT_MAX_BYTES）。 */
const IMPORT_MAX_BYTES = 8 * 1024 * 1024;

/** 单元格是否为空（null/undefined/空白字符串；0 与 false 不是空）。 */
function isEmptyCell(v) {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

/** 表头单元格是否为空（数字/布尔表头也算「不是名字」）。 */
function isEmptyHeader(v) {
  return isEmptyCell(v);
}

/**
 * 数矩阵里**仍带着错误标记**的单元格（`{error:true}` 包装或错误码字符串）。
 *
 * 注意：SheetJS 的 `sheet_to_json` 会把真错误单元格 (t:"e") 变成普通 null，
 * 所以对**真 xlsx** 这个数通常是 0 —— 错误单元格数量要由调用方按 range 扫
 * `cell.t === "e"`（组件的做法）。保留它是为了手造矩阵（含字符串错误码）也能一并计数。
 * @param {unknown[][]} matrix
 * @returns {number}
 */
function matrixToErrorCount(matrix) {
  let n = 0;
  for (const row of Array.isArray(matrix) ? matrix : []) {
    if (!Array.isArray(row)) continue;
    for (const v of row) if (isErrorCell(v)) n++;
  }
  return n;
}

/**
 * SheetJS `sheet_to_json(ws, { header:1, raw:true })` 的输出 → 导入用的 JSON 文本。
 *
 * 这一层把「逐格归一化 / 行列转对象 / 序列化 / 体积上限」串起来，且**不碰 SheetJS**
 * —— 入参只是二维数组，集成测试用真 xlsx 喂进来对拍。
 * @param {unknown[][]} matrix
 * @param {{ headerRow?: number }} [opts]
 * @returns {{ ok: true, text: string } | { ok: false, error: string }}
 */
function convertSheetToJson(matrix, opts) {
  const rowsIn = Array.isArray(matrix) ? matrix : [];
  const normalized = rowsIn.map((row) =>
    (Array.isArray(row) ? row : []).map((v) => normalizeCellValue(v)),
  );
  const conv = sheetMatrixToObjects(normalized, opts);
  if (!conv.ok) return { ok: false, error: conv.error };
  const text = JSON.stringify(conv.rows);
  if (Buffer.byteLength(text, "utf8") > IMPORT_MAX_BYTES) {
    return { ok: false, error: "转换后超过 8 MB，请拆成多个文件" };
  }
  return { ok: true, text };
}

/**
 * 行列矩阵 → 对象数组。
 *
 * 入参的单元格必须**已经归一化过**（见 normalizeCellValue）；本函数只做行列 → 对象。
 *   · 表头取 `headerRow` 行；任一表头为空 → `{ ok:false, error:"第 N 列表头为空" }`（N 从 1 起）
 *   · 尾部全空列丢弃（中间的空列不丢 —— 它的位置要如实报告）
 *   · 全空行跳过；缺失单元格补 null（对象形状一致）
 * @param {unknown[][]} matrix
 * @param {{ headerRow?: number }} [opts]
 * @returns {{ ok: true, rows: Record<string, unknown>[] } | { ok: false, error: string }}
 */
function sheetMatrixToObjects(matrix, opts) {
  const headerRow = opts && typeof opts.headerRow === "number" ? opts.headerRow : 0;
  const rowsIn = Array.isArray(matrix) ? matrix : [];
  const header = rowsIn[headerRow] ?? [];

  // 尾部全空列：从表头末尾往前找第一个非空列；数据行也参与（表头非空但数据到更靠右的列时保留）。
  let width = header.length;
  while (width > 0 && isEmptyHeader(header[width - 1])) {
    const col = width - 1;
    const anyData = rowsIn.some((r, i) => i !== headerRow && !isEmptyCell(Array.isArray(r) ? r[col] : undefined));
    if (anyData) break;
    width--;
  }

  if (width === 0) return { ok: false, error: "工作表没有可导入的表头" };

  const headers = [];
  for (let c = 0; c < width; c++) {
    const h = header[c];
    if (isEmptyHeader(h)) return { ok: false, error: `第 ${c + 1} 列表头为空` };
    headers.push(String(h));
  }

  const rows = [];
  for (let i = headerRow + 1; i < rowsIn.length; i++) {
    const r = Array.isArray(rowsIn[i]) ? rowsIn[i] : [];
    let allEmpty = true;
    for (let c = 0; c < width; c++) {
      if (!isEmptyCell(r[c])) {
        allEmpty = false;
        break;
      }
    }
    if (allEmpty) continue;
    /** @type {Record<string, unknown>} */
    const obj = {};
    for (let c = 0; c < width; c++) obj[headers[c]] = isEmptyCell(r[c]) ? null : r[c];
    rows.push(obj);
  }

  return { ok: true, rows };
}

/**
 * 按工作表 range 数错误单元格（`cell.t === "e"`）。
 *
 * 这是**真 xlsx 的错误计数口径**：`sheet_to_json` 已把它们压成 null，
 * 只有这里还能认出「第几格是错误值」。range 内的每个地址都要看，包括被裁掉的行尾格。
 * @param {{ "!ref"?: string }} ws
 * @param {(addr: string) => unknown} getCell 取单元格（组件传 `ws[addr]`）
 * @param {(ref: string) => { s: { r: number, c: number }, e: { r: number, c: number } }} decodeRange
 * @param {(rc: { r: number, c: number }) => string } encodeCell
 * @returns {number}
 */
function countRangeErrorCells(ws, getCell, decodeRange, encodeCell) {
  if (!ws || !ws["!ref"]) return 0;
  const range = decodeRange(ws["!ref"]);
  let n = 0;
  for (let r = range.s.r; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = getCell(encodeCell({ r, c }));
      if (cell && /** @type {{t?: string}} */ (cell).t === "e") n++;
    }
  }
  return n;
}

module.exports = {
  normalizeCellValue,
  sheetMatrixToObjects,
  matrixToErrorCount,
  countRangeErrorCells,
  convertSheetToJson,
};
