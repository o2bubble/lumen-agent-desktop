// 运行: cd packages/plugins/dbx/ui && node --test ./src/lib/connection-tree.test.mjs
import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  parseNameList,
  filterTables,
  pickDatabase,
  tableSelectSql,
  createRequestGuard,
} = require("./connection-tree.cjs");

// ── 解析：两种文本形状都要认 ──

test("列表式：剥掉表类型与注释，保留含空格的表名", () => {
  const text = "- orders (BASE TABLE)\n- users (BASE TABLE)\n- gen_table_column (BASE TABLE) -- 代码生成表\n";
  assert.deepStrictEqual(parseNameList(text), ["orders", "users", "gen_table_column"]);
});

test("表格式：跳过分隔线与表头", () => {
  const text = "| name | type |\n|---|---|\n| users | BASE TABLE |\n| orders | VIEW |\n";
  assert.deepStrictEqual(parseNameList(text), ["users", "orders"]);
});

test("数据库列表：`- main` → ['main']", () => {
  assert.deepStrictEqual(parseNameList("- main"), ["main"]);
});

test("空文本 → 空数组（不是 [\"\"]）", () => {
  assert.deepStrictEqual(parseNameList(""), []);
  assert.deepStrictEqual(parseNameList(null), []);
});

// ── 过滤：即时、大小写不敏感 ──

const tables = ["users", "Orders", "user_logs", "products"];

test("过滤是子串匹配且不区分大小写", () => {
  assert.deepStrictEqual(filterTables(tables, "USER"), ["users", "user_logs"]);
  assert.deepStrictEqual(filterTables(tables, "ord"), ["Orders"]);
});

test("空查询返回全部；无匹配返回空", () => {
  assert.deepStrictEqual(filterTables(tables, "  "), tables);
  assert.deepStrictEqual(filterTables(tables, "zzz"), []);
});

// ── 选库：多库必须选，单库自动选 ──

test("单库自动选中", () => {
  assert.strictEqual(pickDatabase(["main"]), "main");
});

test("多库不替用户猜（返回 null）", () => {
  assert.strictEqual(pickDatabase(["a", "b", "c"]), null);
});

test("连接自带默认库时优先用它", () => {
  assert.strictEqual(pickDatabase(["a", "b"], "b"), "b");
  assert.strictEqual(pickDatabase(["a", "b"], "missing"), null);
});

test("没有库列表（SQLite）→ null，不阻塞", () => {
  assert.strictEqual(pickDatabase([]), null);
});

// ── 点表生成的 SQL ──

test("点表生成 SELECT * ... LIMIT 100，多库带前缀", () => {
  assert.strictEqual(tableSelectSql("users", "shop"), "SELECT * FROM shop.users LIMIT 100");
  assert.strictEqual(tableSelectSql("users", null), "SELECT * FROM users LIMIT 100");
});

// ── 请求守卫：旧连接的响应不能覆盖新连接 ──

test("旧请求的响应在切换后被丢弃", () => {
  const g = createRequestGuard();
  const oldToken = g.next();        // 连接 A 发起
  const newToken = g.next();        // 切到连接 B 后发起
  assert.strictEqual(g.isCurrent(oldToken), false, "A 的表不能落到 B 的树上");
  assert.strictEqual(g.isCurrent(newToken), true);
});
