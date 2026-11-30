// ── 结构对比纯逻辑 ──────────────────────────────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test lib/schema-diff.test.mjs
//
// 行数组的列位契约见 er-sql.cjs：
//   columns: [table, column, type, is_nullable, column_key, pk, schema, default]
//   fks:     [table, column, ref_schema, ref_table, ref_column, constraint, ordinal]
//   indexes: [table, index, non_unique, column, seq]

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildSide, diffSides, checkPair } = require("./schema-diff.cjs");

// ── 行构造器（按 SQL 列位写）───────────────────────────────────────
const col = (table, name, opts = {}) => [
  table,
  name,
  opts.type ?? "int",
  opts.nullable === false ? "NO" : "YES",
  opts.pk ? "PRI" : "",
  opts.pk ? 1 : 0,
  "",
  opts.dflt ?? null,
];

const fk = (table, column, refTable, refColumn, constraint, ordinal = 1, refSchema = "") => [
  table,
  column,
  refSchema,
  refTable,
  refColumn,
  constraint,
  ordinal,
];

const idx = (table, name, nonUnique, column, seq = 1) => [table, name, nonUnique, column, seq];

function side(columnRows, fkRows = [], indexRows = []) {
  return buildSide({ columnRows, fkRows, indexRows });
}

function tableOf(diff, name) {
  const t = diff.tables.find((x) => x.name === name);
  assert.ok(t, `结果里应有表 ${name}：${diff.tables.map((x) => x.name).join(",")}`);
  return t;
}

function itemOf(list, name) {
  const it = (list || []).find((x) => x.name === name);
  assert.ok(it, `列表里应有 ${name}：${(list || []).map((x) => x.name).join(",")}`);
  return it;
}

// ── 1. 表的四种状态 ────────────────────────────────────────────────
test("表：仅左 / 仅右 / 有差异 / 相同 —— 四种状态与 summary 自洽", () => {
  const left = side([
    col("same", "id", { pk: true }),
    col("leftOnly", "id", { pk: true }),
    col("changed", "id", { pk: true }),
    col("changed", "note", { type: "text" }),
  ]);
  const right = side([
    col("same", "id", { pk: true }),
    col("rightOnly", "id", { pk: true }),
    col("changed", "id", { pk: true }),
    col("changed", "note", { type: "varchar(20)" }),
  ]);

  const d = diffSides(left, right);
  assert.equal(tableOf(d, "same").status, "same");
  assert.equal(tableOf(d, "leftOnly").status, "onlyLeft");
  assert.equal(tableOf(d, "rightOnly").status, "onlyRight");
  assert.equal(tableOf(d, "changed").status, "changed");

  assert.deepEqual(d.summary.tables, { onlyLeft: 1, onlyRight: 1, changed: 1, same: 1 });

  // 相同表只给三个字段（省体积）
  const same = tableOf(d, "same");
  assert.deepEqual(Object.keys(same).sort(), ["columnCount", "name", "status"]);
  assert.deepEqual(same.columnCount, { left: 1, right: 1 });

  // 仅左：右侧列数为 null，列全标 onlyLeft
  const lo = tableOf(d, "leftOnly");
  assert.deepEqual(lo.columnCount, { left: 1, right: null });
  assert.equal(lo.columns.length, 1);
  assert.equal(lo.columns[0].status, "onlyLeft");

  // 输出按名字码点序
  assert.deepEqual(
    d.tables.map((t) => t.name),
    ["changed", "leftOnly", "rightOnly", "same"],
  );
});

// ── 2. 列的四个比较项 ──────────────────────────────────────────────
test("列：type / nullable / pk / default 四项各自能单独报出来", () => {
  const left = side([
    col("t", "id", { pk: true }),
    col("t", "a", { type: "int" }),
    col("t", "b", { nullable: false }),
    col("t", "c", { pk: true }),
    col("t", "d", { dflt: "0" }),
  ]);
  const right = side([
    col("t", "id", { pk: true }),
    col("t", "a", { type: "bigint" }),
    col("t", "b", { nullable: true }),
    col("t", "c", { pk: false }),
    col("t", "d", { dflt: "1" }),
  ]);

  const t = tableOf(diffSides(left, right), "t");
  assert.deepEqual(itemOf(t.columns, "a").fields, ["type"]);
  assert.deepEqual(itemOf(t.columns, "b").fields, ["nullable"]);
  assert.deepEqual(itemOf(t.columns, "c").fields, ["pk"]);
  assert.deepEqual(itemOf(t.columns, "d").fields, ["default"]);
  const idItem = itemOf(t.columns, "id");
  assert.equal(idItem.status, "same");
  // 相同行也带左侧值：详情面板要展示整表形状（两侧一致，给一份）
  assert.deepEqual(idItem.left, { type: "int", nullable: true, pk: true, default: null });
  // 四项都有：一次报全，顺序固定
  const d = diffSides(
    side([col("x", "k", { type: "int", nullable: false, pk: false, dflt: "0" })]),
    side([col("x", "k", { type: "text", nullable: true, pk: true, dflt: null })]),
  );
  assert.deepEqual(itemOf(tableOf(d, "x").columns, "k").fields, ["type", "nullable", "pk", "default"]);
});

test("列：类型比较 trim + 小写（大小写不算差异）；默认值 null 与 \"null\" 不同", () => {
  const left = side([col("t", "a", { type: " VARCHAR(20) " }), col("t", "b", { dflt: null })]);
  const right = side([col("t", "a", { type: "varchar(20)" }), col("t", "b", { dflt: "null" })]);
  const t = tableOf(diffSides(left, right), "t");
  assert.equal(itemOf(t.columns, "a").status, "same", "大小写/空白不算差异");
  assert.deepEqual(itemOf(t.columns, "b").fields, ["default"], "NULL 与字符串 \"null\" 必须区分");
});

test("列：增删分别报 onlyLeft / onlyRight", () => {
  const d = diffSides(
    side([col("t", "gone")]),
    side([col("t", "added")]),
  );
  const t = tableOf(d, "t");
  assert.equal(itemOf(t.columns, "gone").status, "onlyLeft");
  assert.equal(itemOf(t.columns, "added").status, "onlyRight");
  assert.deepEqual(d.summary.columns, { onlyLeft: 1, onlyRight: 1, changed: 0 });
});

// ── 3. 合并列表的顺序：左侧定义序在前，右侧独有追加在后 ────────────
test("合并列表按左侧列序，右侧独有的追加在末尾", () => {
  const left = side([col("t", "b"), col("t", "a")]);   // 定义序 b, a
  const right = side([col("t", "a"), col("t", "c"), col("t", "b")]);
  const t = tableOf(diffSides(left, right), "t");
  assert.deepEqual(
    t.columns.map((c) => c.name),
    ["b", "a", "c"],
    "左侧顺序保持，右侧独有追加",
  );
});

// ── 4. 索引：按名配对，同名不同定义算 changed ──────────────────────
test("索引：增删 / 同名改列 / 复合索引列序不同都算 changed；列序按 seq", () => {
  const left = side(
    [col("t", "id", { pk: true }), col("t", "a"), col("t", "b")],
    [],
    [
      idx("t", "PRIMARY", 0, "id", 1),
      idx("t", "ix_gone", 1, "a", 1),
      idx("t", "ix_def", 1, "a", 1),
      idx("t", "ix_order", 1, "a", 1),
      idx("t", "ix_order", 1, "b", 2),
    ],
  );
  const right = side(
    [col("t", "id", { pk: true }), col("t", "a"), col("t", "b")],
    [],
    [
      idx("t", "PRIMARY", 0, "id", 1),
      idx("t", "ix_added", 1, "b", 1),
      idx("t", "ix_def", 0, "a", 1),              // 唯一性变了
      idx("t", "ix_order", 1, "b", 1),            // 列序反了
      idx("t", "ix_order", 1, "a", 2),
    ],
  );

  const t = tableOf(diffSides(left, right), "t");
  assert.equal(itemOf(t.indexes, "PRIMARY").status, "same");
  assert.equal(itemOf(t.indexes, "ix_gone").status, "onlyLeft");
  assert.equal(itemOf(t.indexes, "ix_added").status, "onlyRight");
  assert.deepEqual(itemOf(t.indexes, "ix_def").fields, ["unique"]);
  assert.deepEqual(itemOf(t.indexes, "ix_order").fields, ["columns"]);
  assert.deepEqual(itemOf(t.indexes, "ix_order").left, { unique: false, columns: ["a", "b"] });
  assert.deepEqual(itemOf(t.indexes, "ix_order").right, { unique: false, columns: ["b", "a"] });
});

// ── 5. 外键：按约束名配对，复合外键拼列 ───────────────────────────
test("外键：复合外键按 ordinal 拼列；目标表/列/约束名不同分别报", () => {
  const left = side(
    [col("t", "a"), col("t", "b"), col("t", "c")],
    [
      fk("t", "a", "p", "id", "fk_one"),
      fk("t", "a", "p", "x", "fk_comp", 1),
      fk("t", "b", "p", "y", "fk_comp", 2),
      fk("t", "c", "p", "id", "fk_moved"),
      fk("t", "a", "p", "id", "fk_gone"),
    ],
  );
  const right = side(
    [col("t", "a"), col("t", "b"), col("t", "c")],
    [
      fk("t", "a", "p", "id", "fk_one"),
      fk("t", "b", "p", "y", "fk_comp", 1),
      fk("t", "a", "p", "x", "fk_comp", 2),
      fk("t", "c", "q", "id", "fk_moved"),
      fk("t", "a", "p", "id", "fk_added"),
    ],
  );

  const t = tableOf(diffSides(left, right), "t");
  assert.equal(itemOf(t.foreignKeys, "fk_one").status, "same");
  // 复合外键的列序反过来时，源列与被引用列**两边**都变了（配对关系跟着变）
  assert.deepEqual(itemOf(t.foreignKeys, "fk_comp").fields, ["columns", "target"]);
  assert.deepEqual(itemOf(t.foreignKeys, "fk_comp").left.columns, ["a", "b"]);
  assert.deepEqual(itemOf(t.foreignKeys, "fk_comp").right.columns, ["b", "a"]);
  assert.deepEqual(itemOf(t.foreignKeys, "fk_comp").left.refColumns, ["x", "y"]);
  assert.deepEqual(itemOf(t.foreignKeys, "fk_comp").right.refColumns, ["y", "x"]);
  assert.deepEqual(itemOf(t.foreignKeys, "fk_moved").fields, ["target"]);
  assert.equal(itemOf(t.foreignKeys, "fk_moved").right.refTable, "q");
  assert.equal(itemOf(t.foreignKeys, "fk_gone").status, "onlyLeft");
  assert.equal(itemOf(t.foreignKeys, "fk_added").status, "onlyRight");
});

test("外键：引用本库归一成空串 —— 两个库名不同的库，同一条外键不算差异", () => {
  // 真机 2026-11-30：同一份 DDL 灌进 dl_web_design / dl_web_design_test，
  // 外键的 REFERENCED_TABLE_SCHEMA 天然各是各的库名 → 114 条全被误报成「目标变了」。
  const left = buildSide({
    columnRows: [col("orders", "user_id"), col("users", "id", { pk: true })],
    fkRows: [fk("orders", "user_id", "users", "id", "fk_orders_user", 1, "dl_web_design")],
    database: "dl_web_design",
  });
  const right = buildSide({
    columnRows: [col("orders", "user_id"), col("users", "id", { pk: true })],
    fkRows: [fk("orders", "user_id", "users", "id", "fk_orders_user", 1, "dl_web_design_test")],
    database: "dl_web_design_test",
  });
  const t = tableOf(diffSides(left, right), "orders");
  assert.equal(t.status, "same", "引用的是各自的本库 → 同一条外键");
  assert.equal(t.foreignKeys, undefined, "相同表不带明细");
});

test("外键：指向第三方 schema 的外键仍按原名比较（不能把跨库引用抹平）", () => {
  const mk = (refSchema) =>
    buildSide({
      columnRows: [col("orders", "user_id")],
      fkRows: [fk("orders", "user_id", "users", "id", "fk_x", 1, refSchema)],
      database: "shop",
    });
  const changed = tableOf(diffSides(mk("shared"), mk("other")), "orders");
  assert.equal(changed.status, "changed");
  assert.deepEqual(itemOf(changed.foreignKeys, "fk_x").fields, ["target"]);
  assert.equal(itemOf(changed.foreignKeys, "fk_x").left.refSchema, "shared");
  assert.equal(itemOf(changed.foreignKeys, "fk_x").right.refSchema, "other");

  // 本库引用 vs 第三方引用 → 也是差异
  const mixed = tableOf(diffSides(mk("shop"), mk("shared")), "orders");
  assert.deepEqual(itemOf(mixed.foreignKeys, "fk_x").fields, ["target"]);
  assert.equal(itemOf(mixed.foreignKeys, "fk_x").left.refSchema, undefined, "本库引用归一成空");
  assert.equal(itemOf(mixed.foreignKeys, "fk_x").right.refSchema, "shared");
});

test("外键：refSchema 为空串时不进 value（SQLite 两侧都空要算相等）", () => {
  const a = side([col("t", "a")], [fk("t", "a", "p", "id", "fk", 1, "")]);
  const b = side([col("t", "a")], [fk("t", "a", "p", "id", "fk", 1, "")]);
  const same = tableOf(diffSides(a, b), "t");
  assert.equal(same.status, "same", "两侧都是空 refSchema → 没有差异");
  assert.equal(same.foreignKeys, undefined, "相同表不带三层明细");

  // 右侧没有这条外键 → 表变 changed，左侧 value 里不出现空的 refSchema
  const only = tableOf(diffSides(a, side([col("t", "a")])), "t");
  assert.equal(only.status, "changed");
  assert.equal(itemOf(only.foreignKeys, "fk").left.refSchema, undefined);
});

// ── 6. 一侧为空 / 索引指向没有列定义的表 ──────────────────────────
test("一侧完全为空：所有表都报 onlyRight（反之亦然）", () => {
  const empty = side([]);
  const full = side([col("a", "id", { pk: true }), col("b", "id", { pk: true })]);
  const d = diffSides(empty, full);
  assert.deepEqual(d.summary.tables, { onlyLeft: 0, onlyRight: 2, changed: 0, same: 0 });
  assert.ok(d.tables.every((t) => t.status === "onlyRight"));
  assert.deepEqual(diffSides(full, empty).summary.tables, { onlyLeft: 2, onlyRight: 0, changed: 0, same: 0 });
});

test("索引/外键行指向没有列定义的表 → 忽略（列是基准）", () => {
  const s = side([col("t", "a")], [fk("ghost", "a", "p", "id", "fk")], [idx("ghost", "ix", 1, "a")]);
  assert.deepEqual([...s.tables.keys()], ["t"]);
  assert.equal(s.tables.get("t").indexes.size, 0);
  assert.equal(s.tables.get("t").fks.size, 0);
});

// ── 7. summary 与内容自洽 ─────────────────────────────────────────
test("summary 的每个计数都能在 tables 里数出来", () => {
  const left = side([
    col("a", "id", { pk: true }),
    col("a", "x"),
    col("b", "id", { pk: true }),
    col("c", "id"),
    col("d", "id"),
    col("e", "id"),
  ], [fk("a", "x", "b", "id", "fk1")], [idx("a", "ix", 1, "x")]);
  const right = side([
    col("a", "id", { pk: true }),
    col("a", "y"),
    col("b", "id", { pk: true }),
    col("c", "id"),
    col("d", "id2"),
    col("f", "id"),
  ], [fk("a", "y", "b", "id", "fk1")], []);

  const d = diffSides(left, right);
  const count = (fn) => d.tables.reduce((n, t) => n + fn(t), 0);
  for (const [k, field] of [["columns", "columns"], ["indexes", "indexes"], ["foreignKeys", "foreignKeys"]]) {
    assert.equal(
      d.summary[k].onlyLeft,
      count((t) => (t[field] || []).filter((x) => x.status === "onlyLeft").length),
      `${k}.onlyLeft`,
    );
    assert.equal(
      d.summary[k].onlyRight,
      count((t) => (t[field] || []).filter((x) => x.status === "onlyRight").length),
      `${k}.onlyRight`,
    );
    assert.equal(
      d.summary[k].changed,
      count((t) => (t[field] || []).filter((x) => x.status === "changed").length),
      `${k}.changed`,
    );
  }
  assert.equal(
    d.summary.tables.changed + d.summary.tables.same + d.summary.tables.onlyLeft + d.summary.tables.onlyRight,
    d.tables.length,
  );
});

// ── 8. 某一类没取到（查询失败）：不比较、给 null —— 不能给 0 ─────────
test("索引/外键不可用：summary 给 null、表里不带该数组，只有索引不同的表算 same", () => {
  const left = side([col("t", "id", { pk: true })], [], [idx("t", "ix", 1, "id")]);
  const right = side([col("t", "id", { pk: true })], [], []);

  // 正常比较：这张表是 changed（索引只在左边有）
  const normal = diffSides(left, right);
  assert.equal(tableOf(normal, "t").status, "changed");
  assert.deepEqual(normal.summary.indexes, { onlyLeft: 1, onlyRight: 0, changed: 0 });

  // 索引取不到：不能报成「左边多一个索引」，也不能报成 0 差异
  const noIdx = diffSides(left, right, { indexes: false });
  assert.equal(noIdx.summary.indexes, null, "没取到就是 null，不是 0");
  assert.equal(tableOf(noIdx, "t").status, "same");
  assert.equal(tableOf(noIdx, "t").indexes, undefined);
  assert.deepEqual(noIdx.summary.foreignKeys, { onlyLeft: 0, onlyRight: 0, changed: 0 }, "外键仍正常比较");
});

// ── 9. checkPair：两侧能不能比 ────────────────────────────────────
test("checkPair：方言不同 / 同一个库 → 拒绝；不同连接同名库 → 允许", () => {
  assert.equal(checkPair({ connectionId: "c1", database: "db1", dialect: "mysql" },
                         { connectionId: "c1", database: "db2", dialect: "mysql" }).ok, true);
  assert.equal(checkPair({ connectionId: "c1", database: "db1", dialect: "mysql" },
                         { connectionId: "c2", database: "db1", dialect: "mysql" }).ok, true);

  const same = checkPair({ connectionId: "c1", database: "db1", dialect: "mysql" },
                         { connectionId: "c1", database: "db1", dialect: "mysql" });
  assert.equal(same.ok, false);
  assert.match(same.error, /同一个库/);

  const sqliteSame = checkPair({ connectionId: "c1", database: "", dialect: "sqlite" },
                               { connectionId: "c1", database: null, dialect: "sqlite" });
  assert.equal(sqliteSame.ok, false, "空库名与 null 是同一个库");

  const sqliteSameMain = checkPair({ connectionId: "c1", database: "main", dialect: "sqlite" },
                                   { connectionId: "c1", database: null, dialect: "sqlite" });
  assert.equal(sqliteSameMain.ok, false, "SQLite 同一连接就是同一个文件 —— 库名不算区分");
  const sqliteTwoConn = checkPair({ connectionId: "c1", database: "main", dialect: "sqlite" },
                                  { connectionId: "c2", database: "main", dialect: "sqlite" });
  assert.equal(sqliteTwoConn.ok, true, "不同连接的同名库是两个文件，可以比");

  const mixed = checkPair({ connectionId: "c1", database: "db1", dialect: "mysql" },
                          { connectionId: "c2", database: "db1", dialect: "sqlite" });
  assert.equal(mixed.ok, false);
  assert.match(mixed.error, /类型不同/);
});
