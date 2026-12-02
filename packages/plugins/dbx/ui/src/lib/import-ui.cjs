"use strict";
// 导入对话框的纯逻辑（无 React、无 IO），测试见 import-ui.test.mjs。
//
// 为什么要单拎出来：格式判定、按钮可用性、表头拼接、失败行格式化这四件事
// 都有「差一点就错」的地方（手写 SQL 的结果导错表 / 表头错位 / 失败行不可读），
// 必须在单元层面钉住，而不是靠点开对话框肉眼确认。

/**
 * 按文件后缀判导入格式。**不做内容嗅探** —— 后端要 `format` 字段来选
 * parseCsv / parseJson，嗅探出错会把 JSON 当 CSV 解析出乱七八糟的列。
 * `.xlsx` 也在这里认：面板内解析成 JSON 文本后，仍以 `format: "json"` 发给后端
 * （后端只认 csv/json，见 `xlsxFormat()`）。
 * @param {string} name 文件名
 * @returns {"csv" | "json" | "xlsx" | null}
 */
function formatOfFile(name) {
  const m = /\.([^./\\]+)$/.exec(String(name || ""));
  if (!m) return null;
  const ext = m[1].toLowerCase();
  if (ext === "csv") return "csv";
  if (ext === "json") return "json";
  if (ext === "xlsx") return "xlsx";
  return null;
}

/**
 * 发给后端的 format：xlsx 在面板里已转成 JSON 文本，后端按 `json` 解析。
 * @param {"csv" | "json" | "xlsx"} fmt
 * @returns {"csv" | "json"}
 */
function uploadFormat(fmt) {
  return fmt === "xlsx" ? "json" : fmt;
}

/**
 * 「导入数据」按钮的禁用原因。返回 null 表示可用。
 *
 * 只有「点表名打开」的结果知道连接/库/表；手写 SQL 的结果不知道该往哪张表导，
 * 即便列名碰巧对上也不猜（猜错 = 数据写进错误的表，且通常不可回滚）。
 * @param {{ connectionId: string, database: string | null, table: string } | null} target
 * @returns {string | null}
 */
function importDisabledReason(target) {
  if (!target) return "只能导入到「点表名打开」的表；手写 SQL 的结果不知道来自哪张表";
  return null;
}

/**
 * 预览表的表头 —— 必须与 `sampleRows` 的列顺序**逐位对齐**。
 *
 * 服务端 `convertRows` 按**目标表列顺序**（targetColumns）摊开每行，
 * 未映射到的目标列也占一个位置（值是 undefined）→ `sampleRows` 的列数可能**多于**
 * mapping 里映射上的列数，且顺序是目标表顺序而非文件列顺序。
 * 而 preview 响应不回传目标列名。
 *
 * 因此不能只取映射到的目标列名（会把数据错位显示在别的列头下）。
 * 这里用 `targetColumns`（由调用方从 editStore.schema 拿到的表结构按原序传入）
 * 重建：每个目标列要么映射到名（就用它），要么是未映射（用 `(未映射)` 占位）。
 * @param {{ name: string }[]} targetColumns 目标表列，按表定义顺序
 * @param {{ fileColumn: string, targetColumn: string | null, convertOk: boolean }[]} mapping
 * @returns {{ name: string, mapped: boolean }[]}
 */
function sampleHeaders(targetColumns, mapping) {
  const mapped = new Set(mapping.map((m) => m.targetColumn).filter((c) => c !== null));
  return targetColumns.map((c) => ({ name: c.name, mapped: mapped.has(c.name) }));
}

/**
 * 把 failures 摊成「每处失败一行」的文本，供可滚动的失败列表用。
 * 行号必须原样保留（D5：要能定位到行），原值用 JSON.stringify（含引号/转义不丢信息）。
 * @param {{ row: number, column: string, value: unknown, reason: string }[]} failures
 * @returns {{ row: number, text: string }[]}
 */
function failureRowLines(failures) {
  return failures.map((f) => ({
    row: f.row,
    text: `第 ${f.row} 行「${f.column}」的值 ${JSON.stringify(f.value)}：${f.reason}`,
  }));
}

module.exports = { formatOfFile, uploadFormat, importDisabledReason, sampleHeaders, failureRowLines };
