// ── 连接树的纯逻辑 ────────────────────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/
//
// 服务端 `/api/databases` 与 `/api/tables` 回的是引擎的**文本**（markdown），
// 不是结构化 JSON。文本有两种形状（实测 2026-11-26 / 2026-11-27）：
//
//   `- users (BASE TABLE)`          ← 列表式（当前引擎）
//   `| name | type |\n|---|---|...`  ← 表格式（旧版/其他引擎）
//
// 解析错不会报错，只会静默显示「0 张表」—— 用户看到的是「没表」，
// 而库里明明有。所以这一层单独钉测试。

/** 解析 `- 名字` / `| 名字 | ... |` 两种列表格式，返回纯名字数组。 */
function parseNameList(text) {
  const lines = String(text ?? "").split("\n");
  const out = [];
  const isTable = lines.some((l) => l.trim().startsWith("|"));
  for (const line of lines) {
    const t = line.trim();
    let name = null;
    if (isTable) {
      if (!t.startsWith("|")) continue;
      const cells = t.split("|").slice(1, -1).map((c) => c.trim());
      name = cells[0];
      if (!name || /^-+$/.test(name) || /^name$/i.test(name)) continue;
    } else {
      const m = t.match(/^[-*]\s+(.+?)\s*$/);
      if (!m) continue;
      // `- gen_table_column (BASE TABLE) -- 代码生成表`：先剥 `-- ...` 注释，
      // 再剥末尾的 ` (...)`；表名本身可能含空格，不能按空格切。
      name = m[1].replace(/\s+--.*$/, "").replace(/\s*\([^)]*\)\s*$/, "").trim();
    }
    if (name) out.push(name);
  }
  return out;
}

/** 表名过滤：即时、不区分大小写的子串匹配。空白查询返回全部。 */
function filterTables(tables, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return tables.slice();
  return tables.filter((t) => t.toLowerCase().includes(q));
}

/**
 * 选定连接后该选哪个库。
 *   · 没有默认库且只有一个库 → 自动选中
 *   · 多库 → null（必须先选，不替用户猜）
 *   · 连接自带的默认库在列表里 → 用它
 *   · 库列表为空 → null（SQLite 之类不需要选库）
 */
function pickDatabase(databases, preferred) {
  const list = databases ?? [];
  if (preferred && list.includes(preferred)) return preferred;
  if (list.length === 1) return list[0];
  return null;
}

/**
 * 点表名时生成的查询（本期只存进 store，编辑器 ticket 消费）。
 * 带库前缀 —— 多库连接不写库名会打到默认库上。
 */
function tableSelectSql(table, database) {
  const prefix = database ? `${database}.` : "";
  return `SELECT * FROM ${prefix}${table} LIMIT 100`;
}

/**
 * 请求序号守卫。
 *
 * 切换连接的瞬间会并发发出「上一条连接的库/表」和「新连接的库/表」两组请求，
 * 响应可能乱序到达。只接受**最新序号**的响应，旧响应一律丢弃 —— 这就是
 * 「切换连接时表树清空重载、不留上一个连接的表」在逻辑层的落点。
 */
function createRequestGuard() {
  let seq = 0;
  return {
    next() {
      return ++seq;
    },
    isCurrent(token) {
      return token === seq;
    },
  };
}

module.exports = { parseNameList, filterTables, pickDatabase, tableSelectSql, createRequestGuard };
