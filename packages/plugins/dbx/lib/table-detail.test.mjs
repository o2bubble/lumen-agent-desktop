// ── 单表结构装配：三条行数组 → 面板展开区的视图模型 ──
//
// 运行: cd packages/plugins/dbx && node --test lib/table-detail.test.mjs
//
// 输入行序契约见 er-graph.cjs 顶部 / er-sql.cjs：
//   columns: [table_name, column_name, column_type, is_nullable, column_key, pk, schema, default]
//   fks:     [table_name, column_name, ref_schema, ref_table, ref_column, constraint_name, ordinal]
//   indexes: [table_name, index_name, non_unique, column_name, seq]
// 本文件只喂行数组，不依赖 02 的 SQL 实现。
//
// spec「单表结构」要求能看清：复合主键、复合唯一索引（单列不能"变唯一"）、
// 复合外键（列必须成组，不拆成多条假外键）。

import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildTableDetail } = require("./table-detail.cjs");

// 行构造小工具（让用例聚焦语义，而不是下标）
const col = (name, type = "int", nullable = "YES", key = "", pk = null, def = null) => [
  "t", name, type, nullable, key, pk, "", def,
];
const idx = (index, nonUnique, column, seq) => ["t", index, nonUnique, column, seq];
const fk = (column, refTable, refColumn, constraint, ordinal = 1) => [
  "t", column, "", refTable, refColumn, constraint, ordinal,
];

test("列：名称/类型/可空/主键/默认值", () => {
  const r = buildTableDetail({
    table: "t",
    columnRows: [
      col("id", "int", "NO", "PRI", 1),
      col("name", "varchar(50)", "YES", "", null, "'x'"),
    ],
  });
  assert.deepStrictEqual(r.columns, [
    { name: "id", type: "int", nullable: false, pk: true, default: null },
    { name: "name", type: "varchar(50)", nullable: true, pk: false, default: "'x'" },
  ]);
});

test("复合主键：每一列都标 pk，不能只标第一列", () => {
  const r = buildTableDetail({
    table: "t",
    columnRows: [col("a", "int", "NO", "", 1), col("b", "int", "NO", "", 2)],
  });
  assert.deepStrictEqual(r.columns.map((c) => c.pk), [true, true]);
});

test("索引：按 index_name 聚合，列按 seq 排序", () => {
  const r = buildTableDetail({
    table: "t",
    indexRows: [
      idx("idx_ab", 1, "b", 2),
      idx("idx_ab", 1, "a", 1),
      idx("PRIMARY", 0, "id", 1),
    ],
  });
  // 索引按名字码点序输出（PRIMARY < idx_ab：大写在小写前）
  assert.deepStrictEqual(r.indexes, [
    { name: "PRIMARY", unique: true, columns: ["id"] },
    { name: "idx_ab", unique: false, columns: ["a", "b"] },
  ]);
});

test("复合唯一索引：整组唯一，不能把任何单列变唯一", () => {
  // (a,b) 是唯一索引 —— 单独的 a、单独的 b 都并不唯一。
  // 必须带上列定义：没有列定义时 r.columns 是空的，下面的断言会被空集合
  // 整条跳过（"没数据当成好消息"）。
  const r = buildTableDetail({
    table: "t",
    columnRows: [col("a"), col("b")],
    indexRows: [idx("uq_ab", 0, "a", 1), idx("uq_ab", 0, "b", 2)],
  });
  assert.deepStrictEqual(r.indexes, [{ name: "uq_ab", unique: true, columns: ["a", "b"] }]);
  // 两列都在，且**都没有** unique 标记（用 in 判存在，而不是 `?? false` 兜底）
  const cols = Object.fromEntries(r.columns.map((c) => [c.name, c]));
  assert.ok(cols.a && cols.b, "列应在结果里");
  assert.strictEqual("unique" in cols.a, false, "复合唯一索引不能让 a 变唯一");
  assert.strictEqual("unique" in cols.b, false, "复合唯一索引不能让 b 变唯一");
});

test("单列唯一索引才让该列唯一", () => {
  const r = buildTableDetail({
    table: "t",
    columnRows: [col("email"), col("a"), col("b")],
    indexRows: [
      idx("uq_email", 0, "email", 1),
      // 复合唯一 (a,b) 与单列唯一 email 并存：只有 email 带 unique
      idx("uq_ab", 0, "a", 1),
      idx("uq_ab", 0, "b", 2),
    ],
  });
  assert.deepStrictEqual(r.indexes, [
    { name: "uq_ab", unique: true, columns: ["a", "b"] },
    { name: "uq_email", unique: true, columns: ["email"] },
  ]);
  const cols = Object.fromEntries(r.columns.map((c) => [c.name, c]));
  assert.strictEqual(cols.email.unique, true, "单列唯一索引应让 email 变唯一");
  assert.strictEqual("unique" in cols.a, false);
  assert.strictEqual("unique" in cols.b, false);
});

test("复合外键：多列成组，不拆成多条假外键", () => {
  const r = buildTableDetail({
    table: "t",
    fkRows: [fk("a", "p", "pa", "fk_ab", 1), fk("b", "p", "pb", "fk_ab", 2)],
  });
  assert.deepStrictEqual(r.foreignKeys, [
    {
      name: "fk_ab",
      columns: ["a", "b"],
      refTable: "p",
      refColumns: ["pa", "pb"],
    },
  ]);
});

test("单列外键给出便于显示的 column / refColumn", () => {
  const r = buildTableDetail({
    table: "t",
    fkRows: [fk("user_id", "users", "id", "fk_user", 1)],
  });
  assert.deepStrictEqual(r.foreignKeys, [
    { name: "fk_user", column: "user_id", columns: ["user_id"], refTable: "users", refColumn: "id", refColumns: ["id"] },
  ]);
});

test("不属于 table 的行被丢弃（防 SQL 过滤失效时静默混入别的表）", () => {
  const other = ["other", "x", "int", "YES", "", null, "", null];
  const r = buildTableDetail({
    table: "t",
    columnRows: [col("id"), other],
    indexRows: [idx("PRIMARY", 0, "id", 1), ["other", "idx", 1, "x", 1]],
    fkRows: [["other", "x", "", "z", "zx", "fk_o", 1]],
  });
  assert.deepStrictEqual(r.columns.map((c) => c.name), ["id"]);
  assert.deepStrictEqual(r.indexes.map((i) => i.name), ["PRIMARY"]);
  assert.deepStrictEqual(r.foreignKeys, []);
});

test("空输入 → 三段空数组", () => {
  assert.deepStrictEqual(buildTableDetail({ table: "t" }), {
    columns: [],
    indexes: [],
    foreignKeys: [],
  });
});
