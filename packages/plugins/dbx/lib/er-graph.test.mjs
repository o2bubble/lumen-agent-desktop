// ── ER 图装配：行数据 → 图表结构（含基数）──
//
// 运行: cd packages/plugins/dbx && node --test lib/er-graph.test.mjs
//
// 行数组的列顺序是 er-sql.cjs（ticket 01）的契约：
//   columns: table_name, column_name, column_type, is_nullable, column_key
//   fks:     table_name, column_name, ref_schema, ref_table, ref_column, constraint_name, ordinal
//   indexes: table_name, index_name, non_unique, column_name, seq
// 本文件只喂行数组，不依赖 01 的实现。

import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildGraph } = require("./er-graph.cjs");

// 行构造小工具（让用例聚焦在语义上，而不是下标）
const col = (table, name, key = "") => [table, name, "int", "YES", key];
const fk = (table, columnName, refSchema, refTable, refColumn, constraint, ordinal = 1) => [
  table,
  columnName,
  refSchema,
  refTable,
  refColumn,
  constraint,
  ordinal,
];
const idx = (table, indexName, nonUnique, columnName, seq = 1) => [
  table,
  indexName,
  nonUnique,
  columnName,
  seq,
];
// MySQL：单列主键用 column_key === 'PRI'
const pkCol = (table, name) => col(table, name, "PRI");

// ── 验收 1：链式 A→B→C ───────────────────────────────────────────────
test("链式 A→B→C：三张表、两条边", () => {
  const graph = buildGraph({
    columnRows: [pkCol("a", "id"), pkCol("b", "id"), pkCol("c", "id")],
    fkRows: [fk("b", "id", "", "a", "id", "fk_b_a"), fk("c", "id", "", "b", "id", "fk_c_b")],
    indexRows: [],
  });

  assert.deepStrictEqual(
    graph.tables.map((t) => t.name),
    ["a", "b", "c"],
  );
  assert.strictEqual(graph.edges.length, 2);
  assert.deepStrictEqual(
    graph.edges.map((e) => [e.from.table, e.to.table]),
    [
      ["b", "a"],
      ["c", "b"],
    ],
  );
  assert.strictEqual(graph.skippedTables, 0);

  const b = graph.tables.find((t) => t.name === "b");
  assert.deepStrictEqual(b.columns, [{ name: "id", type: "int", nullable: true, pk: true }]);
});

// ── 验收 2：复合外键 → 一条边 ─────────────────────────────────────────
test("复合外键（同一 constraint 两行）→ 一条边，不是两条", () => {
  const graph = buildGraph({
    columnRows: [
      pkCol("orders", "id"),
      col("orders", "a"),
      col("orders", "b"),
      pkCol("ref", "x"),
      pkCol("ref", "y"),
    ],
    fkRows: [
      fk("orders", "a", "", "ref", "x", "fk_order_ref", 1),
      fk("orders", "b", "", "ref", "y", "fk_order_ref", 2),
    ],
    indexRows: [],
  });

  assert.strictEqual(graph.edges.length, 1);
  const [edge] = graph.edges;
  assert.deepStrictEqual(edge.from, { table: "orders", column: "a" });
  assert.deepStrictEqual(edge.to, { table: "ref", column: "x" });
  assert.strictEqual(edge.name, "fk_order_ref");
  assert.strictEqual(edge.cardinality, "N:1");
});

// ── 验收 3：单列主键 → 1:1；普通列 → N:1 ─────────────────────────────
test("单列主键上的外键 → 1:1；普通列上的外键 → N:1", () => {
  const graph = buildGraph({
    columnRows: [pkCol("profile", "id"), pkCol("account", "id")],
    fkRows: [
      // account.id 是单列主键 → 外键引用它 → 1:1
      fk("account", "id", "", "profile", "id", "fk_account_profile"),
    ],
    indexRows: [],
  });
  assert.strictEqual(graph.edges.length, 1);
  assert.strictEqual(graph.edges[0].cardinality, "1:1");

  const graph2 = buildGraph({
    columnRows: [pkCol("profile", "id"), pkCol("order", "id"), col("order", "profile_id")],
    fkRows: [fk("order", "profile_id", "", "profile", "id", "fk_order_profile")],
    indexRows: [],
  });
  assert.strictEqual(graph2.edges.length, 1);
  assert.strictEqual(graph2.edges[0].cardinality, "N:1");
});

test("单列唯一索引覆盖的外键列 → 1:1", () => {
  const graph = buildGraph({
    columnRows: [pkCol("profile", "id"), pkCol("account", "id"), col("account", "profile_id")],
    fkRows: [fk("account", "profile_id", "", "profile", "id", "fk_acc_profile")],
    indexRows: [idx("account", "uq_profile", 0, "profile_id")],
  });
  assert.strictEqual(graph.edges[0].cardinality, "1:1");
});

// ── 验收 4：复合唯一索引 (a,b) 不让 a 变唯一 ─────────────────────────
test("复合唯一索引 (a,b) 覆盖 a → 仍是 N:1（变异验证：有唯一索引就算唯一必红）", () => {
  const graph = buildGraph({
    columnRows: [
      pkCol("profile", "id"),
      pkCol("membership", "id"),
      col("membership", "org_id"),
      col("membership", "profile_id"),
    ],
    fkRows: [fk("membership", "profile_id", "", "profile", "id", "fk_m_profile")],
    // (org_id, profile_id) 上的复合唯一索引：只让组合唯一，单看 profile_id 不唯一
    indexRows: [
      idx("membership", "uq_org_profile", 0, "org_id", 1),
      idx("membership", "uq_org_profile", 0, "profile_id", 2),
    ],
  });
  assert.strictEqual(graph.edges.length, 1);
  assert.strictEqual(graph.edges[0].cardinality, "N:1");
});

test("复合主键 (a,b) 不让 a 变唯一 → N:1", () => {
  const graph = buildGraph({
    columnRows: [
      pkCol("profile", "id"),
      ["link", "left", "int", "NO", "PRI"],
      ["link", "right", "int", "NO", "PRI"],
    ],
    fkRows: [fk("link", "left", "", "profile", "id", "fk_l_p")],
    indexRows: [],
  });
  assert.strictEqual(graph.edges.length, 1);
  assert.strictEqual(graph.edges[0].cardinality, "N:1");
});

test("sqlite 风格列：pk 序号在第 6 位（p.pk > 0）也算主键", () => {
  const graph = buildGraph({
    columnRows: [
      ["t", "id", "INTEGER", "NO", "", 1],
      ["ref", "id", "INTEGER", "NO", "", 1],
      ["t", "ref_id", "INTEGER", "YES", "", 0],
    ],
    fkRows: [fk("t", "ref_id", "", "ref", "id", "fk_t_ref_0")],
    indexRows: [],
  });
  assert.strictEqual(graph.edges.length, 1);
  assert.strictEqual(graph.edges[0].cardinality, "N:1");
  const t = graph.tables.find((x) => x.name === "t");
  assert.deepStrictEqual(t.columns, [
    { name: "id", type: "INTEGER", nullable: false, pk: true },
    { name: "ref_id", type: "INTEGER", nullable: true, pk: false },
  ]);
});

// ── 验收 5：ref_schema 权威 ───────────────────────────────────────────
test("ref_schema 指向不存在的 schema → 丢边 + skippedTables 计数，不回退到同名表", () => {
  const graph = buildGraph({
    columnRows: [
      ["orders", "id", "int", "NO", "PRI", 0, "sales"],
      ["orders", "order_id", "int", "YES", "", 0, "sales"],
      ["customers", "id", "int", "NO", "PRI", 0, "sales"],
    ],
    // sales.orders.order_id → archive.customers（archive 未收集）
    fkRows: [fk("orders", "order_id", "archive", "customers", "id", "fk_ord_cust")],
    indexRows: [],
  });
  // 绝不能画成指向 sales.customers
  assert.deepStrictEqual(graph.edges, []);
  assert.strictEqual(graph.skippedTables, 1);
});

test("ref_schema 指定且存在 → 只在那个 schema 匹配", () => {
  const graph = buildGraph({
    columnRows: [
      ["orders", "id", "int", "NO", "PRI", 0, "sales"],
      ["orders", "order_id", "int", "YES", "", 0, "sales"],
      ["customers", "id", "int", "NO", "PRI", 0, "sales"],
      ["customers", "id", "int", "NO", "PRI", 0, "archive"],
    ],
    fkRows: [fk("orders", "order_id", "archive", "customers", "id", "fk_ord_cust")],
    indexRows: [],
  });
  assert.strictEqual(graph.edges.length, 1);
  assert.deepStrictEqual(graph.edges[0].to, {
    table: "customers",
    schema: "archive",
    column: "id",
  });
});

// ── 验收 6：未限定 schema、多 schema 同名表 → 丢边 ────────────────────
test("未限定 schema、两个 schema 有同名表 → 丢边，不猜", () => {
  const graph = buildGraph({
    columnRows: [
      ["orders", "id", "int", "NO", "PRI", 0, "sales"],
      ["orders", "order_id", "int", "YES", "", 0, "sales"],
      ["customers", "id", "int", "NO", "PRI", 0, "sales"],
      ["customers", "id", "int", "NO", "PRI", 0, "archive"],
    ],
    fkRows: [fk("orders", "order_id", "", "customers", "id", "fk_ord_cust")],
    indexRows: [],
  });
  assert.deepStrictEqual(graph.edges, []);
});

// ── 单 schema 无列 schema 信息时按名匹配（MySQL / SQLite 常态）────────
test("列行没有 schema 信息时按表名匹配（MySQL/SQLite 常态）", () => {
  const graph = buildGraph({
    columnRows: [pkCol("customers", "id"), pkCol("orders", "id"), col("orders", "customer_id")],
    fkRows: [fk("orders", "customer_id", "", "customers", "id", "fk_ord_cust")],
    indexRows: [],
  });
  assert.strictEqual(graph.edges.length, 1);
  assert.strictEqual(graph.edges[0].cardinality, "N:1");
});

// ── 验收 7：非 ASCII 表名原样保留 ─────────────────────────────────────
test("非 ASCII 表名（房屋照度对照）原样保留，按码点排序", () => {
  const graph = buildGraph({
    columnRows: [
      ["场所", "id", "int", "NO", "PRI"],
      ["房屋照度对照", "id", "int", "NO", "PRI"],
      ["房屋照度对照", "place_id", "int", "YES", ""],
    ],
    fkRows: [fk("房屋照度对照", "place_id", "", "场所", "id", "fk_light_place")],
    indexRows: [],
  });
  // 码点序（非 localeCompare）：'场' 是 U+573A，'房' 是 U+623F → 场所在前
  assert.deepStrictEqual(
    graph.tables.map((t) => t.name),
    ["场所", "房屋照度对照"],
  );
  assert.strictEqual(graph.edges.length, 1);
  assert.deepStrictEqual(graph.edges[0].from, { table: "房屋照度对照", column: "place_id" });
  assert.deepStrictEqual(graph.edges[0].to, { table: "场所", column: "id" });
});

// ── 验收 8：悬空边 ───────────────────────────────────────────────────
test("悬空边：目标表没有列行 → 丢边 + skippedTables 计数", () => {
  const graph = buildGraph({
    columnRows: [pkCol("orders", "id"), col("orders", "customer_id")],
    fkRows: [fk("orders", "customer_id", "", "customers", "id", "fk_ord_cust")],
    indexRows: [],
  });
  assert.deepStrictEqual(graph.edges, []);
  assert.strictEqual(graph.skippedTables, 1);
});
