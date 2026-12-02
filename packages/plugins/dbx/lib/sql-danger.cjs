// ── 面板手动执行：危险 SQL 扫描（纯逻辑，零依赖）──
//
// spec `.scratch/dbx-structure/spec.md`「危险 SQL 确认」。这条路径只服务面板
// 编辑框里**用户自己点执行**的语句；AI 那条路已有审批闸门，**不要**在这里重复介入。
//
// 形态是多语句（编辑框里可以写 `SELECT 1; DROP TABLE t`），所以**不能只判首词**：
// 首词是 SELECT 不代表整段安全。做法是先做一次「变形」把会骗过判定器的东西去掉，
// 再逐条扫：
//   1. 剥注释（`--` / `/* */`）—— 注释里的 DROP 不是语句
//   2. 剥字符串字面量（`'...'` / `"..."`，含 `''`、`""` 转义）—— `'drop me'` 不是语句，
//      里面的分号也不能当语句分隔
//   3. 按分号切分（此时已在字面量之外，直接切）
//   4. 每条判首关键字：命中名单 → 危险；DELETE/UPDATE 在本条里没有 WHERE → 危险
//   5. 没有可识别首关键字的非空语句 → 危险（fail closed：拿不准宁可多问一次）
//
// 名单**直接 require** ai-safety 的 DANGER_SQL / DANGER_SQL_EXTRA —— AI 闸门与面板
// 必须问同一批语句，各写一份必然漂移。DELETE/UPDATE 的 WHERE 检查和 classifySql
// 同理（都是「本语句内有没有独立 WHERE」），这里按语句逐条判而非整段。
//
// 误报的代价是一次点击；漏报的代价是数据。两端不对称，所以一切拿不准都往危险靠。

"use strict";

const { DANGER_SQL, DANGER_SQL_EXTRA } = require("./ai-safety.cjs");

const DANGER = new Set([...DANGER_SQL, ...DANGER_SQL_EXTRA]);

/**
 * 把 SQL 折叠成「只有语句骨架」的文本：
 *   · 注释 → 一个空格
 *   · 字符串字面量（含引号）→ 占位符 `''`（保留引号，免得两个相邻 token 粘成一个词）
 * 其余字符原样保留，所以回给确认框的 text 仍然可读。
 *
 * 为什么要先折叠再切分号：字符串里可能有 `;`、`DROP`、`WHERE`，直接按分号切
 * 会把字面量内容当成语句。
 */
function foldLiteralsAndComments(sql) {
  let out = "";
  const n = sql.length;
  let i = 0;
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    // 行注释：到换行为止（保留换行，语句之间不至于粘在一起）
    if (c === "-" && next === "-") {
      const nl = sql.indexOf("\n", i + 2);
      out += " ";
      i = nl === -1 ? n : nl; // 换行留给下一轮原样输出
      continue;
    }
    // 块注释：到 */ 为止；未闭合 → 吃到尾（剩下的内容不可信，fold 成空）
    if (c === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      out += " ";
      i = end === -1 ? n : end + 2;
      continue;
    }
    // 字符串字面量：'...' 或 "..."，内部重复引号是转义（'' / ""）
    if (c === "'" || c === '"') {
      const q = c;
      i += 1;
      while (i < n) {
        if (sql[i] === q) {
          if (sql[i + 1] === q) {
            i += 2; // 转义引号，继续
            continue;
          }
          i += 1; // 闭合
          break;
        }
        i += 1;
      }
      out += "''"; // 占位：两条相邻字面量之间不会粘词，也不会被当成 WHERE/DROP
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

// 首关键字只认**字母开头**的 token（SQL 关键字都是字母）。
// `@@@`、`(1` 这类解析不出关键字 → 返回 ""，由调用方按 fail closed 判危险。
function firstWord(text) {
  const s = String(text == null ? "" : text).trimStart();
  const m = /^[A-Za-z][A-Za-z0-9_$]*/.exec(s);
  return m ? m[0].toUpperCase() : "";
}

/**
 * 扫出一段 SQL 里**有风险**的语句。
 *
 * @param {string} sql
 * @returns {Array<{ keyword: string, text: string }>}
 *   keyword：该语句首关键字（大写）；text：剥注释/字符串后的可读骨架，给确认框用。
 */
function findDangerousStatements(sql) {
  const folded = foldLiteralsAndComments(String(sql == null ? "" : sql));
  const out = [];
  for (const raw of folded.split(";")) {
    const text = raw.trim();
    if (text === "") continue; // 空语句（只有分号/空白）不算
    const keyword = firstWord(text);
    let dangerous = false;
    if (keyword === "") {
      // 非空却没有可识别首词 —— 解析拿不准，fail closed
      dangerous = true;
    } else if (DANGER.has(keyword)) {
      dangerous = true;
    } else if (keyword === "DELETE" || keyword === "UPDATE") {
      // 只判本语句内有没有独立的 WHERE 词；字符串已被折叠，不会误命中
      if (!/\bWHERE\b/i.test(text)) dangerous = true;
    }
    if (dangerous) out.push({ keyword, text });
  }
  return out;
}

module.exports = {
  findDangerousStatements,
  // 供「执行 .sql 文件」数语句条数复用折叠/切分（票 01），保持同一套语义
  maskSql: foldLiteralsAndComments,
  splitStatements: (folded) => folded.split(";"),
};
