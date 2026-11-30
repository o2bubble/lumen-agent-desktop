// 给 TS 侧的类型声明（实现见 import-parse.cjs，测试见 import-parse.test.mjs）
//
// 导入的数据流：parseCsv / parseJson → mapColumns → convertRows。
// 这里的所有函数**不抛错、不写库**：解析错误进 errors，转换失败进 failures，
// 由调用方看到「有错就整体拒绝」，绝不静默跳过某行（spec D5）。

export interface ParseResult {
  headers: string[];
  rows: unknown[][];
  errors: string[];
}

export interface TargetColumn {
  name: string;
  type?: string | null;
}

export interface ColumnMapping {
  /** mapping[i] = 文件第 i 列对应的目标列名；null 表示该文件列被忽略 */
  mapping: (string | null)[];
  /** 文件里有、表里没有的列 */
  unmappedFileColumns: string[];
  /** 表里有、文件里没有映射到的列 */
  missingRequired: string[];
}

export interface ConvertFailure {
  /** 数据行号，从 1 起（不含表头） */
  row: number;
  column: string;
  value: unknown;
  reason: string;
}

export interface ConvertResult {
  /** 按 targetColumns 顺序摊开的行；未映射到的目标列为 undefined */
  rows: unknown[][];
  failures: ConvertFailure[];
}

/** CSV → headers / rows / errors。剥 BOM，支持引号、"" 转义、CRLF/LF；列数不齐的行进 errors。 */
export function parseCsv(text: string): ParseResult;

/** JSON 对象数组 → headers（键并集，首次出现顺序）/ rows / errors。非对象数组进 errors。 */
export function parseJson(text: string): ParseResult;

/** 按列名（trim + 小写）映射，不按位置。 */
export function mapColumns(args: {
  headers: string[];
  targetColumns: TargetColumn[];
}): ColumnMapping;

/** 按目标列类型转换；空串 → null；失败逐条记（不抛错、不跳过）。 */
export function convertRows(args: {
  rows: unknown[][];
  mapping: (string | null)[];
  targetColumns: TargetColumn[];
}): ConvertResult;
