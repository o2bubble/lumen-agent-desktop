// ── 导入解析：CSV / JSON → 行数组，列映射，类型转换（纯逻辑，零依赖）──
//
// 调用方（server.cjs 的 /api/import/preview）拿到这四个函数的结果：
//   解析 → 映射 → 转换 → 由调用方生成 INSERT / 报拒绝原因。
// 这里**不抛错**、**不写库**：失败一律收集成列表交给调用方决定整体拒绝。
//
// 两个不能省的规则（spec D4 / ticket 07）：
//   1. BOM 必须剥 —— 04 号票给导出加了 BOM，用户把导出的文件再导回来时
//      不剥就是 `\ufeffid` 这种列名，按名字映射静默对不上；
//   2. 列映射按名字（trim + 小写），**不按位置** —— 位置映射在列顺序变了之后
//      静默错位，是「数据写到错误的列」级别的事故。

"use strict";

// ── CSV ──

/**
 * 解析 CSV 文本。
 * 支持双引号包裹（内部 "" 转义、可含逗号与换行）、\r\n 与 \n、首部 BOM。
 *
 * @param {string} text
 * @returns {{ headers: string[], rows: string[][], errors: string[] }}
 */
function parseCsv(text) {
  const errors = [];
  let src = typeof text === "string" ? text : "";
  // 只剥文件开头的 BOM
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);

  const records = [];
  let field = "";
  let record = [];
  let inQuotes = false;
  let i = 0;
  const n = src.length;

  const pushField = () => {
    record.push(field);
    field = "";
  };
  const pushRecord = () => {
    pushField();
    records.push(record);
    record = [];
  };

  while (i < n) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      pushField();
      i += 1;
      continue;
    }
    if (ch === "\r") {
      // \r\n 或单独的 \r 都当换行
      pushRecord();
      i += src[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    if (ch === "\n") {
      pushRecord();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  // 末尾没有换行符：把最后一条记录收进来
  if (field !== "" || record.length > 0) pushRecord();

  if (records.length === 0) return { headers: [], rows: [], errors };

  // 全空行（只有一个空字段）视为空行，跳过
  const isBlank = (r) => r.length === 1 && r[0] === "";
  const headers = records[0];
  const rows = [];
  for (let r = 1; r < records.length; r++) {
    const rec = records[r];
    if (isBlank(rec)) continue;
    const lineNo = r; // 数据行序号，从 1 起（不含表头）
    if (rec.length !== headers.length) {
      errors.push(
        `第 ${lineNo} 行有 ${rec.length} 个字段，表头有 ${headers.length} 个`,
      );
      continue;
    }
    rows.push(rec);
  }
  return { headers, rows, errors };
}

// ── JSON ──

/**
 * 解析 JSON（只接受对象数组）。
 * 列名取所有对象的键并集，顺序按首次出现；缺失的键对应 undefined。
 *
 * @param {string} text
 * @returns {{ headers: string[], rows: unknown[][], errors: string[] }}
 */
function parseJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return {
      headers: [],
      rows: [],
      errors: [`JSON 解析失败：${e && e.message ? e.message : String(e)}`],
    };
  }
  if (!Array.isArray(data)) {
    return {
      headers: [],
      rows: [],
      errors: ["顶层必须是对象数组（形如 [{...}, {...}]）"],
    };
  }
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (v === null || typeof v !== "object" || Array.isArray(v)) {
      return {
        headers: [],
        rows: [],
        errors: [`第 ${i + 1} 项不是对象（嵌套或不支持的形状）`],
      };
    }
  }
  const headers = [];
  const seen = new Set();
  for (const obj of data) {
    for (const k of Object.keys(obj)) {
      if (!seen.has(k)) {
        seen.add(k);
        headers.push(k);
      }
    }
  }
  const rows = data.map((obj) => headers.map((k) => obj[k]));
  return { headers, rows, errors: [] };
}

// ── 列映射 ──

const norm = (s) => String(s).trim().toLowerCase();

/**
 * 按列名把文件列映射到目标列（spec D4：trim + 小写，不按位置）。
 *
 * @param {{ headers: string[], targetColumns: {name:string,type?:string}[] }} args
 * @returns {{ mapping: (string|null)[], unmappedFileColumns: string[], missingRequired: string[] }}
 *   mapping[i] = 文件第 i 列应对齐到的目标列名；null = 忽略该文件列。
 */
function mapColumns({ headers, targetColumns }) {
  const targets = targetColumns || [];
  const byName = new Map();
  for (const col of targets) byName.set(norm(col.name), col.name);

  const used = new Set();
  const mapping = [];
  const unmappedFileColumns = [];
  for (const h of headers) {
    const targetName = byName.get(norm(h));
    if (targetName === undefined) {
      mapping.push(null);
      unmappedFileColumns.push(h);
    } else {
      mapping.push(targetName);
      used.add(targetName);
    }
  }
  const missingRequired = targets
    .filter((c) => !used.has(c.name))
    .map((c) => c.name);
  return { mapping, unmappedFileColumns, missingRequired };
}

// ── 类型转换 ──

function typeFamily(type) {
  const t = String(type || "").toLowerCase();
  if (/int|serial/.test(t)) return "int";
  if (/decimal|numeric|float|double|real/.test(t)) return "float";
  if (/bool|bit/.test(t)) return "bool";
  return "string";
}

/**
 * 按目标列类型转换单个值（spec D5）。失败抛错，由 convertRows 收集成 failures；
 * 空字符串 → null。
 */
function convertValue(raw, family) {
  if (raw === null || raw === undefined) return null;
  // 非字符串（JSON 来源）：原值已是正确类型就直接用，否则按失败处理
  if (typeof raw !== "string") {
    if (family === "int") {
      if (typeof raw === "number" && Number.isInteger(raw)) return raw;
      throw new Error("不是整数");
    }
    if (family === "float") {
      if (typeof raw === "number" && Number.isFinite(raw)) return raw;
      throw new Error("不是数值");
    }
    if (family === "bool") {
      if (typeof raw === "boolean") return raw;
      throw new Error("不是布尔值");
    }
    return raw;
  }

  const v = raw.trim();
  if (v === "") return null; // 空串 → null

  if (family === "int") {
    if (!/^[+-]?\d+$/.test(v)) throw new Error("不是整数");
    const num = Number(v);
    if (!Number.isSafeInteger(num)) throw new Error("超出安全整数范围");
    return num;
  }
  if (family === "float") {
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v)) {
      throw new Error("不是数值");
    }
    const num = Number(v);
    if (!Number.isFinite(num)) throw new Error("不是数值");
    return num;
  }
  if (family === "bool") {
    const l = v.toLowerCase();
    if (l === "0" || l === "false") return false;
    if (l === "1" || l === "true") return true;
    throw new Error("不是布尔值（应为 0/1/true/false）");
  }
  return raw; // 其它 → 原样字符串（不 trim，保留用户内容）
}

/**
 * 按 mapping 把文件行摊成目标列顺序并做类型转换。
 *
 * @param {{ rows: unknown[][], mapping: (string|null)[], targetColumns: {name:string,type?:string}[] }} args
 * @returns {{ rows: unknown[][], failures: {row:number, column:string, value:unknown, reason:string}[] }}
 *   row 从 1 起（数据行，不含表头）。
 */
function convertRows({ rows, mapping, targetColumns }) {
  const targets = targetColumns || [];
  const typeByName = new Map();
  for (const c of targets) typeByName.set(c.name, c.type);
  // 目标列顺序 = targetColumns 的顺序（INSERT 列清单同序）
  const out = [];
  const failures = [];

  for (let r = 0; r < rows.length; r++) {
    const fileRow = rows[r];
    const byTarget = new Map();
    for (let f = 0; f < mapping.length; f++) {
      const targetName = mapping[f];
      if (targetName === null || targetName === undefined) continue;
      if (!typeByName.has(targetName)) continue; // 映射到的目标列不存在 → 忽略
      byTarget.set(targetName, fileRow[f]);
    }

    const convRow = [];
    for (const col of targets) {
      if (!byTarget.has(col.name)) {
        // 表里这列没被映射到 → 留 undefined，由调用方按默认/NULL 处理
        convRow.push(undefined);
        continue;
      }
      const raw = byTarget.get(col.name);
      try {
        convRow.push(convertValue(raw, typeFamily(col.type)));
      } catch (e) {
        failures.push({
          row: r + 1,
          column: col.name,
          value: raw,
          reason: e && e.message ? e.message : String(e),
        });
        convRow.push(raw);
      }
    }
    out.push(convRow);
  }
  return { rows: out, failures };
}

module.exports = { parseCsv, parseJson, mapColumns, convertRows };
