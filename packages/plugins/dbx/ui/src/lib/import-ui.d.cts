// 给 TS 侧的类型声明（实现见 import-ui.cjs，测试见 import-ui.test.mjs）

export interface ImportMapping {
  fileColumn: string;
  targetColumn: string | null;
  convertOk: boolean;
}

export interface ImportFailure {
  row: number;
  column: string;
  value: unknown;
  reason: string;
}

export interface ImportTarget {
  connectionId: string;
  database: string | null;
  table: string;
}

/** 按文件后缀判格式（csv / json），不认的返回 null。 */
export function formatOfFile(name: string): "csv" | "json" | null;

/** 「导入数据」按钮的禁用原因；null = 可用。 */
export function importDisabledReason(target: ImportTarget | null): string | null;

/** 预览表的表头：按目标表列顺序，未映射的列也占位（与 sampleRows 逐位对齐）。 */
export function sampleHeaders(
  targetColumns: { name: string }[],
  mapping: ImportMapping[],
): { name: string; mapped: boolean }[];

/** failures 摊成「每处失败一行」的文本。 */
export function failureRowLines(failures: ImportFailure[]): { row: number; text: string }[];
