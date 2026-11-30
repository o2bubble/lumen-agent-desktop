/** 结果表格的单元格显示工具 —— 主表格与脚本逐条视图共用，避免两套实现漂移。 */

/** 单元格显示文本。 */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

export function isNull(v: unknown): boolean {
  return v === null || v === undefined;
}

/** 超过这个长度就截断显示，避免一行撑爆横向滚动。 */
export const CELL_TRUNCATE = 120;
