// ── 对象列表：保留类型（table / view）──
//
// 运行: cd packages/plugins/dbx && node --test lib/object-list.test.mjs
//
// spec `.scratch/dbx-structure/spec.md`「对象列表：保留类型」。
// 旧的 parseNameList（ui/src/lib/connection-tree.cjs）把 `(...)` 后缀剥掉，
// 类型信息就此丢失 —— 这里同一份输入，但输出 { name, kind }。**旧函数不动**。
//
// 两种文本形状（实测，见 connection-tree.cjs 顶部注释）：
//   `- users (BASE TABLE)` / `- v_users (VIEW)`        ← 列表式
//   `| name | type |\n|---|---|\n| users | BASE TABLE |` ← 表格式
//
// 分类规则（ticket 01）：
//   VIEW / 其它未知类型标记（如 SYSTEM VIEW）→ "view"
//   完全没有标记 → "table"

import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseObjectList } = require("./object-list.cjs");

test("列表式：带 (BASE TABLE) / (VIEW) 后缀，保留类型", () => {
  const text = ["- users (BASE TABLE)", "- v_users (VIEW)"].join("\n");
  assert.deepStrictEqual(parseObjectList(text), [
    { name: "users", kind: "table" },
    { name: "v_users", kind: "view" },
  ]);
});

test("表格式：表头与分隔行跳过，按 type 列分类", () => {
  const text = [
    "| name | type |",
    "|---|---|",
    "| users | BASE TABLE |",
    "| v_users | VIEW |",
  ].join("\n");
  assert.deepStrictEqual(parseObjectList(text), [
    { name: "users", kind: "table" },
    { name: "v_users", kind: "view" },
  ]);
});

test("未知类型标记（SYSTEM VIEW）归到 view", () => {
  assert.deepStrictEqual(parseObjectList("- information_schema.TABLES (SYSTEM VIEW)"), [
    { name: "information_schema.TABLES", kind: "view" },
  ]);
  assert.deepStrictEqual(
    parseObjectList("| name | type |\n|---|---|\n| x | SYSTEM VIEW |"),
    [{ name: "x", kind: "view" }],
  );
});

test("完全没有类型标记 → table", () => {
  assert.deepStrictEqual(parseObjectList("- users"), [{ name: "users", kind: "table" }]);
  // 表格式只有一列名
  assert.deepStrictEqual(parseObjectList("| name |\n|---|\n| users |"), [
    { name: "users", kind: "table" },
  ]);
});

test("列表式末尾的 -- 注释不算类型、也不算名字", () => {
  const text = "- gen_table_column (BASE TABLE) -- 代码生成表";
  assert.deepStrictEqual(parseObjectList(text), [
    { name: "gen_table_column", kind: "table" },
  ]);
});

test("空输入 → 空数组", () => {
  assert.deepStrictEqual(parseObjectList(""), []);
  assert.deepStrictEqual(parseObjectList(null), []);
  assert.deepStrictEqual(parseObjectList(undefined), []);
});

test("表名含空格不被切断；表格式多余单元格忽略", () => {
  assert.deepStrictEqual(parseObjectList("- my table (VIEW)"), [
    { name: "my table", kind: "view" },
  ]);
  assert.deepStrictEqual(
    parseObjectList("| name | type | rows |\n|---|---|---|\n| t | BASE TABLE | 5 |"),
    [{ name: "t", kind: "table" }],
  );
});

test("保留表中出现顺序，不排序", () => {
  const text = "- zeta (BASE TABLE)\n- alpha (VIEW)";
  assert.deepStrictEqual(parseObjectList(text).map((o) => o.name), ["zeta", "alpha"]);
});
