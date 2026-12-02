// ── 手动执行危险 SQL 的判定（纯逻辑，零依赖）────────────────────────
//
// 用途：编辑框里用户自己点「执行」时，先找出**将执行的那段 SQL** 里的危险语句。
// 只做确认，不写策略、不进审批队列 —— AI 那条路走 /__mcp 已有审批闸门。
// 规格：`.scratch/dbx-structure/spec.md`「危险 SQL 确认」。
//
// ⚠️ 关键字名单与票 01 的 `lib/sql-danger.cjs` 是同一份语义（那边扫描全段）。
//   票 01 的 lib/sql-danger.cjs 落地后应改为 require 它，保持同一份名单；
//   在那之前这里就地维护 DANGER_KEYWORDS 常量。
//
// 规则（与 ai-safety.cjs 的 classifySql 同口径，故意交宽）：
//   1. 先剥字符串字面量（'…' / "…" / `…` / [..]）与注释（-- / / * * / / #），
//      免得 `SELECT 'DROP'`、`-- DROP TABLE` 被误判；
//   2. 再按 `;` 切成语句（切的时候字面量内与注释内的分号不算）；
//   3. 逐条剥前导注释 → 取首关键字 → 命中名单 = 危险；
//   4. DELETE / UPDATE 无独立 WHERE 词 = 危险；
//   5. 拿不准一律判危险（误报 = 一次点击，漏报 = 数据）。
//
// 运行测试: node --test src/lib/danger-sql.test.mjs

"use strict";

// 破坏数据/结构的常规危险词
const DANGER_KEYWORDS = new Set(["DROP", "TRUNCATE", "ALTER"]);
// 提权与服务控制
const DANGER_KEYWORDS_EXTRA = new Set([
  "GRANT", "REVOKE", "CREATE", "RENAME", "SET", "LOAD", "KILL", "PURGE",
  "INSTALL", "UNINSTALL", "RESET", "SHUTDOWN", "FLUSH", "LOCK", "UNLOCK",
  "HANDLER", "CALL", "EXECUTE", "PREPARE", "DEALLOCATE", "ANALYZE", "OPTIMIZE",
  "REPAIR", "CHECK", "CHECKSUM",
]);

/**
 * 把 SQL 里「不该被当语法看」的片段换成空格（等长替换，便于保留偏移）：
 *   - 行注释 `--…` 与 MySQL 的 `#…`（到行尾）
 *   - 块注释 `/*…*\/`（不嵌套）
 *   - 单引号 `'…'`、双引号 `"…"`、反引号 `` `…` ``、方括号 `[…]`
 * 未闭合的字面量/注释一律吞到结尾 —— 解析拿不准，交给后续「空语句跳过、
 * 有字不算空」兜底，整体仍可能判危险。
 */
function maskSql(sql) {
  const s = String(sql == null ? "" : sql);
  const out = new Array(s.length);
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    // 行注释：-- 后须跟空白/行尾（MySQL 口径），否则 `a--b` 是算式不是注释
    if (c === "-" && s[i + 1] === "-" && (i + 2 >= s.length || /[\s]/.test(s[i + 2]))) {
      while (i < s.length && s[i] !== "\n") out[i++] = " ";
      continue;
    }
    if (c === "#") {
      while (i < s.length && s[i] !== "\n") out[i++] = " ";
      continue;
    }
    if (c === "/" && s[i + 1] === "*") {
      out[i++] = " ";
      out[i++] = " ";
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) out[i++] = " ";
      if (i < s.length) {
        out[i++] = " ";
        out[i++] = " ";
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      const q = c;
      out[i++] = " ";
      while (i < s.length) {
        if (s[i] === "\\" && q !== "`") {
          // 反斜杠转义（MySQL）：连同下一个字符一起吞
          out[i++] = " ";
          if (i < s.length) out[i++] = " ";
          continue;
        }
        if (s[i] === q) {
          if (s[i + 1] === q) {
            // '' 双写转义
            out[i++] = " ";
            out[i++] = " ";
            continue;
          }
          out[i++] = " ";
          break;
        }
        out[i++] = " ";
      }
      continue;
    }
    if (c === "[") {
      out[i++] = " ";
      while (i < s.length) {
        if (s[i] === "]") {
          out[i++] = " ";
          break;
        }
        out[i++] = " ";
      }
      continue;
    }
    out[i++] = c;
  }
  return out.join("");
}

/**
 * 按分号切语句（调用方应传 maskSql 之后的结果，否则字面量里的 `;` 会切断）。
 * 返回的每段保留原 SQL 的偏移区间（[start, end)），便于把原文切回给弹窗展示。
 * 纯空白段跳过。
 */
function splitStatements(masked) {
  const s = String(masked == null ? "" : masked);
  const spans = [];
  let start = 0;
  for (let i = 0; i <= s.length; i++) {
    if (i === s.length || s[i] === ";") {
      const seg = s.slice(start, i);
      if (seg.trim()) spans.push({ start, end: i, text: seg });
      start = i + 1;
    }
  }
  return spans;
}

/** 取首关键字（大写）。空串 = 没有关键字。 */
function firstKeyword(maskedSeg) {
  const m = String(maskedSeg).match(/[A-Za-z_][A-Za-z0-9_$]*/);
  return m ? m[0].toUpperCase() : "";
}

/** 该段里是否有独立的 WHERE 词（字面量已剥离，`'where'` 不会误算）。 */
function hasWhere(maskedSeg) {
  return /\bWHERE\b/i.test(maskedSeg);
}

/**
 * 判断单条（已 mask 的）语句是否危险。返回原因串或 null。
 */
function dangerReason(maskedSeg) {
  const kw = firstKeyword(maskedSeg);
  if (kw === "") return null; // 空段（调用方已保证 trim 非空；纯注释被 mask 后为空）
  if (DANGER_KEYWORDS.has(kw) || DANGER_KEYWORDS_EXTRA.has(kw)) return kw;
  if (kw === "DELETE" || kw === "UPDATE") {
    return hasWhere(maskedSeg) ? null : `${kw} 没有 WHERE`;
  }
  return null;
}

/**
 * 扫描整段 SQL，返回危险语句列表。
 *
 * 每条：{ sql: 原文片段, reason: 命中原因 }。空数组 = 无危险。
 * 纯注释段不算语句，也不弹窗。
 */
function findDangerousStatements(sql) {
  const raw = String(sql == null ? "" : sql);
  const masked = maskSql(raw);
  const found = [];
  for (const span of splitStatements(masked)) {
    const reason = dangerReason(span.text);
    if (!reason) continue;
    // 用原文里对应区间切片 —— 弹窗要给人看真实的语句（含字面量）
    const original = raw.slice(span.start, span.end).trim();
    found.push({ sql: original || span.text.trim(), reason });
  }
  return found;
}

module.exports = {
  findDangerousStatements,
  // 导出内部件方便测试/未来复用
  maskSql,
  splitStatements,
  DANGER_KEYWORDS,
  DANGER_KEYWORDS_EXTRA,
};
