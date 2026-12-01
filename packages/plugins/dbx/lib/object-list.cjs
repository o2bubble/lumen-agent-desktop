// ── 对象列表解析：保留表/视图类型（纯逻辑，零依赖）──
//
// spec `.scratch/dbx-structure/spec.md`「对象列表：保留类型」。
//
// 旧的 parseNameList（ui/src/lib/connection-tree.cjs）语义是「纯名字数组」，
// 把 `- v_users (VIEW)` 的括号后缀剥掉了，类型信息就此丢失；别处还在用它，
// **不改它**。这里同一份输入，输出 { name, kind }。
//
// 两种文本形状（实测 2026-11-26 / 11-27）：
//   `- users (BASE TABLE)` / `- v_users (VIEW)`          ← 列表式（当前引擎）
//   `| name | type |\n|---|---|\n| users | BASE TABLE |` ← 表格式（旧版/其他引擎）
//
// 分类：VIEW / 其它未知类型标记 → "view"；完全没有标记 → "table"。
// 未知类型归到 view 是保守选择：视图是只读对象，误当表去删才更糟。

"use strict";

/** 类型标记文本 → kind。含 VIEW（含 SYSTEM VIEW）都是 view，空即 table。 */
function kindOf(type) {
  const t = String(type == null ? "" : type).trim().toUpperCase();
  if (t === "") return "table";
  return t.includes("VIEW") ? "view" : "table";
}

function parseObjectList(text) {
  const lines = String(text == null ? "" : text).split("\n");
  const out = [];
  // 表格形状：任一行以 `|` 开头。两种形状不会混在同一段文本里。
  const isTable = lines.some((l) => l.trim().startsWith("|"));

  for (const line of lines) {
    const t = line.trim();
    if (isTable) {
      if (!t.startsWith("|")) continue;
      const cells = t.split("|").slice(1, -1).map((c) => c.trim());
      const name = cells[0] || "";
      // 表头 / 分隔行（|---|）跳过
      if (name === "" || /^-+$/.test(name) || /^name$/i.test(name)) continue;
      out.push({ name, kind: kindOf(cells[1]) });
    } else {
      const m = t.match(/^[-*]\s+(.+?)\s*$/);
      if (!m) continue;
      // 先剥 `-- ...` 注释，再把末尾的 ` (...)` 单独取出来当类型标记；
      // 表名本身可能含空格，所以只认「末尾括号」这一种后缀。
      const body = m[1].replace(/\s+--.*$/, "");
      const typeMatch = /\s*\(([^)]*)\)\s*$/.exec(body);
      const type = typeMatch ? typeMatch[1] : "";
      const name = (typeMatch ? body.slice(0, typeMatch.index) : body).trim();
      if (name) out.push({ name, kind: kindOf(type) });
    }
  }
  return out;
}

module.exports = { parseObjectList };
