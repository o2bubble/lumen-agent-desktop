// ── 手动执行危险 SQL 的判定（纯逻辑，零依赖）────────────────────────
//
// **服务端与面板共用这一份**（面板经 Vite `@shared` 别名打包进来）。同一件事
// 以前有两份实现（`lib/sql-danger.cjs` 与 `ui/src/lib/danger-sql.cjs`），靠一条
// 15 样本的契约测试绑着 —— 两份已经漂过一次（掩码细节、未知关键字处理都不同）。
// 现在只剩一份；`ui/src/lib` 里不再有副本。
//
// 用途：编辑框里用户自己点「执行」、以及执行 .sql 文件前，找出**将执行的这段
// SQL** 里的危险语句。只做确认，不写策略、不进审批队列 —— AI 那条路走
// /__mcp 的审批闸门（lib/ai-safety.cjs 的 classifySql）。
//
// 规则（故意交宽）：
//   1. 把注释与字符串字面量换成**等长空格**（保留偏移，便于把原文切回给弹窗）：
//        `-- …`（后须跟空白/行尾，MySQL 口径）、`#…`、`/* … */`
//        `'…'` / `"…"` / `` `…` `` / `[…]`，含 `''` 双写与反斜杠转义
//   2. 在掩码文本上按 `;` 切段（字面量/注释里的分号不算）
//   3. 逐段取首关键字：命中名单 → 危险；DELETE/UPDATE 本段内无独立 WHERE → 危险
//   4. 非空但解析不出首关键字 → 危险（fail closed：误报的代价是一次点击，
//      漏报的代价是数据）
//
// 名单与 AI 闸门**同一份**（ai-safety.cjs 从这里 import）：两边必须问同一批语句。
//
// 运行测试: node --test lib/sql-danger.test.mjs

"use strict";

/** 破坏数据/结构的常规危险词。 */
const DANGER_KEYWORDS = new Set(["DROP", "TRUNCATE", "ALTER"]);

/**
 * 提权与服务控制（0.9.0 code review 补）。此前对未列出的首关键字一律兜底
 * write，`GRANT ALL PRIVILEGES`、`CREATE USER`、`SET GLOBAL`、`LOAD DATA INFILE`、
 * `KILL` 这些能被 AI 无审批执行。
 *
 * ⚠️ **明知代价的取舍**：按首词匹配、不做子句解析，所以 `CREATE TABLE ...`、
 * `SET @var = 1` 也会被问一次。用户明确接受「宁可多问一句」—— 提权漏问一次是
 * 不可逆的。别为了少问去猜子命令（DROP INDEX 与 DROP TABLE 同险，
 * SET @x 与 SET GLOBAL 不同险，但按首词分不开）。
 */
const DANGER_KEYWORDS_EXTRA = new Set([
  "GRANT", "REVOKE", "CREATE", "RENAME", "SET", "LOAD", "KILL", "PURGE",
  "INSTALL", "UNINSTALL", "RESET", "SHUTDOWN", "FLUSH", "LOCK", "UNLOCK",
  "HANDLER", "CALL", "EXECUTE", "PREPARE", "DEALLOCATE", "ANALYZE", "OPTIMIZE",
  "REPAIR", "CHECK", "CHECKSUM",
]);

/** 无法识别首关键字时的原因文案（确认框要显示人话，不能是空串）。 */
const UNRECOGNIZED = "无法识别的语句";

/**
 * 把 SQL 里「不该被当语法看」的片段换成空格（**等长替换**，偏移不变）。
 *
 * 未闭合的字面量/注释一律吞到结尾 —— 解析拿不准，交给后续「空段跳过、
 * 有字判首词」兜底。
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
    // MySQL 的 # 行注释
    if (c === "#") {
      while (i < s.length && s[i] !== "\n") out[i++] = " ";
      continue;
    }
    // 块注释（不嵌套）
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
    // 引号字面量：'…' / "…" / `…`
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
    // SQL Server 的 [标识符]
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
 * 按分号切语句（传 maskSql 之后的结果，否则字面量里的 `;` 会切断）。
 *
 * 返回 `{ start, end, text }`：text 是**掩码后**的片段，start/end 是它在原文里
 * 的偏移 —— 调用方要给人看真实 SQL 时用 `original.slice(start, end)`。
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

/** 取首关键字（大写）。空串 = 没有可识别的关键字。 */
function firstKeyword(maskedSeg) {
  const m = String(maskedSeg).match(/[A-Za-z_][A-Za-z0-9_$]*/);
  return m ? m[0].toUpperCase() : "";
}

/** 该段里是否有独立的 WHERE 词（字面量已掩码，`'where'` 不会误算）。 */
function hasWhere(maskedSeg) {
  return /\bWHERE\b/i.test(maskedSeg);
}

/**
 * 判断单条（已 mask 的）语句是否危险。返回 `{ keyword, reason }` 或 null。
 *
 * `reason` 是给确认框的人话：命中的关键字本身，或「DELETE 没有 WHERE」，
 * 或「无法识别的语句」。
 */
function dangerOf(maskedSeg) {
  const keyword = firstKeyword(maskedSeg);
  if (keyword === "") return { keyword, reason: UNRECOGNIZED };
  if (DANGER_KEYWORDS.has(keyword) || DANGER_KEYWORDS_EXTRA.has(keyword)) {
    return { keyword, reason: keyword };
  }
  if (keyword === "DELETE" || keyword === "UPDATE") {
    return hasWhere(maskedSeg) ? null : { keyword, reason: `${keyword} 没有 WHERE` };
  }
  return null;
}

/**
 * 扫描整段 SQL，返回危险语句列表（按出现顺序）。
 *
 * 每条：`{ keyword, reason, text }` —— text 是**原文**片段（含字面量，弹窗
 * 要给人看真实语句）。空数组 = 无危险；纯注释段不算语句。
 */
function findDangerousStatements(sql) {
  const raw = String(sql == null ? "" : sql);
  const masked = maskSql(raw);
  const found = [];
  for (const span of splitStatements(masked)) {
    const d = dangerOf(span.text);
    if (!d) continue;
    // 展示用**原文**切片（字面量要保留）；但跳过前导注释 —— masked 里注释
    // 是空格，第一个非空白字符的位置就是语句真正的开头。
    const lead = span.text.search(/\S/);
    const start = span.start + (lead < 0 ? 0 : lead);
    const original = raw.slice(start, span.end).trim();
    found.push({ keyword: d.keyword, reason: d.reason, text: original || span.text.trim() });
  }
  return found;
}

module.exports = {
  DANGER_KEYWORDS,
  DANGER_KEYWORDS_EXTRA,
  maskSql,
  splitStatements,
  findDangerousStatements,
};
