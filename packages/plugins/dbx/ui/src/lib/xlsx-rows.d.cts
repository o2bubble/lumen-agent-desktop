// 给 TS 侧的类型声明（实现见 xlsx-rows.cjs，测试见 xlsx-rows.test.mjs）

/** 归一化后的单元格值。 */
export type CellValue = string | number | boolean | null;

/**
 * 单元格归一化。
 * Date → "YYYY-MM-DD"（时分秒非零 → "YYYY-MM-DDTHH:mm:ss"，本地时间）；
 * number / boolean / string 原样；null / undefined / 错误值 → null。
 */
export function normalizeCellValue(v: unknown): CellValue;

export type SheetMatrixResult =
  | { ok: true; rows: Record<string, CellValue>[] }
  | { ok: false; error: string };

/**
 * 行列矩阵 → 对象数组。入参单元格须已归一化。
 * 任一表头为空 → `{ ok:false, error:"第 N 列表头为空" }`（N 从 1 起）；
 * 尾部全空列丢弃、全空行跳过、缺失单元格补 null。
 */
export function sheetMatrixToObjects(
  matrix: unknown[][],
  opts?: { headerRow?: number },
): SheetMatrixResult;

/**
 * 数矩阵里仍带错误标记的单元格。真 xlsx 经 sheet_to_json 后错误值已是 null，
 * 此处通常为 0 —— 组件另按 range 扫 `cell.t === "e"` 计数。
 */
export function matrixToErrorCount(matrix: unknown[][]): number;

/**
 * 按工作表 range 数错误单元格（`cell.t === "e"`）。真 xlsx 的错误计数口径。
 */
export function countRangeErrorCells(
  ws: { "!ref"?: string },
  getCell: (addr: string) => unknown,
  decodeRange: (ref: string) => { s: { r: number; c: number }; e: { r: number; c: number } },
  encodeCell: (rc: { r: number; c: number }) => string,
): number;

export type ConvertSheetResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

/**
 * SheetJS `sheet_to_json(ws, { header:1, raw:true })` 的输出 → 导入用 JSON 文本。
 * 错误值归 null；空表头 → `ok:false`；结果超过 8 MB → `ok:false`。
 */
export function convertSheetToJson(
  matrix: unknown[][],
  opts?: { headerRow?: number },
): ConvertSheetResult;
