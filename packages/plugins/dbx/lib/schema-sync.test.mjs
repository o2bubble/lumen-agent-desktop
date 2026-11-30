// ── 结构同步纯逻辑 ──────────────────────────────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test lib/schema-sync.test.mjs
//
// 这个模块**只生成 SQL 文本，绝不执行**。唯一要守住的硬性质：
// 生成的每一条语句都是加法 —— 不含 DROP/MODIFY/CHANGE/RENAME/TRUNCATE/DELETE/UPDATE。
//
// 差异夹具通过**真实的** schema-diff.cjs 构造，不手搓 diff 结构：
// 输入契约（diffSides 的输出）变了，这里会跟着变红。
//
// 行数组的列位契约见 er-sql.cjs：
//   columns: [table, column, type, is_nullable, column_key, pk, schema, default]
//   fks:     [table, column, ref_schema, ref_table, ref_column, constraint, ordinal]
//   indexes: [table, index, non_unique, column, seq]

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildSide, diffSides } = require("./schema-diff.cjs");
const { buildSyncPlan } = require("./schema-sync.cjs");

// ── 夹具 ──────────────────────────────────────────────────────────

/** 列行：[table, column, type, is_nullable, column_key, pk, schema, default] */
function col(table, column, type = "int", extra = {}) {
  const { nullable = true, pk = false, default: def = null } = extra;
  return [table, column, type, nullable ? "YES" : "NO", pk ? "PRI" : "", pk ? 1 : 0, "db", def];
}

/** 索引行：[table, index, non_unique, column, seq] */
function idx(table, index, columns, { unique = false } = {}) {
  return columns.map((c, i) => [table, index, unique ? 0 : 1, c, i + 1]);
}

/** 外键行：[table, column, ref_schema, ref_table, ref_column, constraint, ordinal] */
function fk(table, constraint, columns, refTable, refColumns, { refSchema = "db" } = {}) {
  return columns.map((c, i) => [table, c, refSchema, refTable, refColumns[i], constraint, i + 1]);
}

function side({ columns = [], indexes = [], fks = [] } = {}) {
  return buildSide({ columnRows: columns, indexRows: indexes, fkRows: fks, database: "db" });
}

function DDL(name, { refs = [], engine = "InnoDB DEFAULT CHARSET=utf8", extra = "" } = {}) {
  const body = [
    "  `id` bigint(20) NOT NULL AUTO_INCREMENT,",
    "  `name` varchar(255) DEFAULT NULL,",
    ...refs.map(
      (r, i) =>
        `  CONSTRAINT \`fk_${name}_${i}\` FOREIGN KEY (\`${r.col}\`) REFERENCES \`${r.table}\` (\`id\`),`,
    ),
    "  PRIMARY KEY (`id`)",
  ].join("\n");
  return `CREATE TABLE \`${name}\` (\n${body}\n) ENGINE=${engine}${extra}`;
}

/** 便捷：一个常见输入 → plan */
function plan(left, right, opts = {}) {
  const diff = diffSides(side(left), side(right));
  return buildSyncPlan({ diff, direction: "leftToRight", ...opts });
}

function kindsOf(statements) {
  return statements.map((s) => s.kind);
}

// ── 四种加法差异 ──────────────────────────────────────────────────

test("表只在源侧有 → 原样 CREATE TABLE", () => {
  const ddl = DDL("orders");
  const p = plan({ columns: [col("orders", "id")] }, {}, { sourceDdl: new Map([["orders", ddl]]) });
  assert.deepEqual(kindsOf(p.statements), ["createTable"]);
  const s = p.statements[0];
  assert.equal(s.sql, ddl);
  assert.equal(s.table, "orders");
});

test("列只在源侧有 → ALTER TABLE ... ADD COLUMN", () => {
  const p = plan(
    { columns: [col("users", "id", "bigint", { pk: true }), col("users", "age")] },
    { columns: [col("users", "id", "bigint", { pk: true })] },
  );
  assert.deepEqual(kindsOf(p.statements), ["addColumn"]);
  const sql = p.statements[0].sql;
  assert.match(sql, /^ALTER TABLE `users` ADD COLUMN/);
  assert.match(sql, /`age` int/);
  assert.equal(p.statements[0].table, "users");
});

test("索引只在源侧有 → ADD INDEX / ADD UNIQUE / ADD PRIMARY（列顺序保留）", () => {
  const p = plan(
    {
      columns: [col("u", "a"), col("u", "b")],
      indexes: [
        ...idx("u", "k_name", ["a"]),
        ...idx("u", "u_ab", ["b", "a"], { unique: true }),
        ...idx("u", "PRIMARY", ["a"]),
      ],
    },
    { columns: [col("u", "a"), col("u", "b")] },
  );
  const sqls = p.statements.map((s) => s.sql);
  assert.equal(sqls.length, 3);
  assert.ok(sqls.some((s) => s === "ALTER TABLE `u` ADD INDEX `k_name` (`a`)"), sqls.join("\n"));
  assert.ok(sqls.some((s) => s === "ALTER TABLE `u` ADD UNIQUE `u_ab` (`b`, `a`)"), sqls.join("\n"));
  assert.ok(sqls.some((s) => s === "ALTER TABLE `u` ADD PRIMARY KEY (`a`)"), sqls.join("\n"));
  assert.ok(p.statements.every((s) => s.kind === "addIndex"));
});

test("外键只在源侧有 → ADD CONSTRAINT ... FOREIGN KEY；本库引用不带库名前缀", () => {
  const p = plan(
    {
      columns: [col("orders", "id"), col("orders", "user_id")],
      fks: fk("orders", "fk_user", ["user_id"], "users", ["id"]),
    },
    { columns: [col("orders", "id"), col("orders", "user_id")] },
  );
  assert.deepEqual(kindsOf(p.statements), ["addForeignKey"]);
  const sql = p.statements[0].sql;
  assert.match(sql, /^ALTER TABLE `orders` ADD CONSTRAINT `fk_user` FOREIGN KEY \(`user_id`\) REFERENCES `users` \(`id`\)/);
  assert.doesNotMatch(sql, /`db`\./);
  assert.doesNotMatch(sql, / ON DELETE| ON UPDATE/);
});

test("复合外键按列顺序拼出", () => {
  const p = plan(
    {
      columns: [col("t", "a"), col("t", "b")],
      fks: fk("t", "fk_ab", ["a", "b"], "ref", ["x", "y"]),
    },
    { columns: [col("t", "a"), col("t", "b")] },
  );
  assert.match(p.statements[0].sql, /FOREIGN KEY \(`a`, `b`\) REFERENCES `ref` \(`x`, `y`\)/);
});

test("引用第三方 schema 的外键保留库名前缀", () => {
  const p = plan(
    {
      columns: [col("t", "a")],
      fks: fk("t", "fk_x", ["a"], "other_table", ["id"], { refSchema: "otherdb" }),
    },
    { columns: [col("t", "a")] },
  );
  assert.match(p.statements[0].sql, /REFERENCES `otherdb`\.`other_table` \(`id`\)/);
});

test("反向同步 rightToLeft 对称正确", () => {
  const ddl = DDL("orders");
  const diff = diffSides(
    side({}),
    side({
      columns: [col("orders", "id"), col("orders", "extra")],
      indexes: idx("orders", "k_extra", ["extra"]),
      fks: fk("orders", "fk_extra", ["extra"], "ref", ["id"], { refSchema: "db" }),
    }),
  );
  const p = buildSyncPlan({
    diff,
    direction: "rightToLeft",
    sourceDdl: new Map([["orders", ddl]]),
    tableEmptiness: new Map(),
  });
  // 整张表只在源侧有 → 一条 CREATE 就带走了列/索引/外键，不再重复出 ALTER
  assert.deepEqual(kindsOf(p.statements), ["createTable"]);
  assert.match(p.statements[0].sql, /^CREATE TABLE `orders`/);
});

// ── 危险项：只展示不生成 ──────────────────────────────────────────

test("changed 的列 → 进 skipped，不进 statements", () => {
  const p = plan(
    { columns: [col("users", "id", "bigint"), col("users", "name", "varchar(255)")] },
    { columns: [col("users", "id", "bigint"), col("users", "name", "varchar(50)")] },
  );
  assert.equal(p.statements.length, 0);
  const item = p.skipped.find((s) => s.table === "users" && s.name === "name");
  assert.ok(item, JSON.stringify(p.skipped));
  assert.equal(item.kind, "column");
  assert.equal(item.reason, "改类型可能截断数据，请手工确认");
});

test("目标侧独有的表/列/索引/外键 → 进 skipped", () => {
  const p = plan(
    { columns: [col("shared", "id")] },
    {
      columns: [col("shared", "id"), col("shared", "old_col"), col("legacy", "id")],
      indexes: idx("shared", "old_idx", ["id"]),
      fks: fk("shared", "old_fk", ["id"], "legacy", ["id"]),
    },
  );
  assert.equal(p.statements.length, 0);
  const byKind = (kind, name) => p.skipped.some((s) => s.kind === kind && s.name === name);
  assert.ok(byKind("table", "legacy"), JSON.stringify(p.skipped));
  assert.ok(byKind("column", "old_col"));
  assert.ok(byKind("index", "old_idx"));
  assert.ok(byKind("foreignKey", "old_fk"));
  for (const s of p.skipped) assert.equal(s.reason, "目标侧多出来的不自动删除");
});

// ── DDL 加工 ──────────────────────────────────────────────────────

test("AUTO_INCREMENT=<数字> 被去掉，裸 AUTO_INCREMENT 保留", () => {
  const withNum = DDL("a", { extra: " AUTO_INCREMENT=123" });
  const p = plan({ columns: [col("a", "id")] }, {}, { sourceDdl: new Map([["a", withNum]]) });
  assert.doesNotMatch(p.statements[0].sql, /AUTO_INCREMENT=\d/);
  assert.match(p.statements[0].sql, /`id` bigint\(20\) NOT NULL AUTO_INCREMENT,/);
});

// ── 风险标签（D6）─────────────────────────────────────────────────

test("风险：CREATE TABLE → safe", () => {
  const p = plan({ columns: [col("n", "id")] }, {}, { sourceDdl: new Map([["n", DDL("n")]]) });
  assert.equal(p.statements[0].risk, "safe");
});

test("风险：非空表 + ADD COLUMN NOT NULL 无默认值 → willFail + 原因", () => {
  const p = plan(
    { columns: [col("t", "id"), col("t", "req", "int", { nullable: false })] },
    { columns: [col("t", "id")] },
    { tableEmptiness: new Map([["t", true]]) },
  );
  const s = p.statements[0];
  assert.equal(s.risk, "willFail");
  assert.ok(s.riskReason && s.riskReason.length > 0);
});

test("风险：非空表 + ADD COLUMN NOT NULL 有默认值 → safe", () => {
  const p = plan(
    { columns: [col("t", "id"), col("t", "req", "int", { nullable: false, default: "0" })] },
    { columns: [col("t", "id")] },
    { tableEmptiness: new Map([["t", true]]) },
  );
  assert.equal(p.statements[0].risk, "safe");
});

test("风险：空表 + ADD COLUMN NOT NULL 无默认值 → safe", () => {
  const p = plan(
    { columns: [col("t", "id"), col("t", "req", "int", { nullable: false })] },
    { columns: [col("t", "id")] },
    { tableEmptiness: new Map([["t", false]]) },
  );
  assert.equal(p.statements[0].risk, "safe");
});

test("风险：非空表 + ADD COLUMN 允许 NULL → safe", () => {
  const p = plan(
    { columns: [col("t", "id"), col("t", "opt")] },
    { columns: [col("t", "id")] },
    { tableEmptiness: new Map([["t", true]]) },
  );
  assert.equal(p.statements[0].risk, "safe");
});

test("风险：ADD INDEX → slow", () => {
  const p = plan(
    { columns: [col("u", "a")], indexes: idx("u", "k_a", ["a"]) },
    { columns: [col("u", "a")] },
    { tableEmptiness: new Map([["u", true]]) },
  );
  assert.equal(p.statements[0].risk, "slow");
});

test("风险：ADD CONSTRAINT → mayFail", () => {
  const p = plan(
    { columns: [col("o", "a")], fks: fk("o", "fk_a", ["a"], "ref", ["id"]) },
    { columns: [col("o", "a")] },
  );
  assert.equal(p.statements[0].risk, "mayFail");
});

// ── 建表拓扑排序 ──────────────────────────────────────────────────

test("拓扑排序：A 引用 B → B 的 CREATE 在前（即使源顺序相反）", () => {
  const a = DDL("a", { refs: [{ table: "b", col: "id" }] });
  const b = DDL("b");
  const p = plan(
    { columns: [col("a", "id"), col("b", "id")] },
    {},
    {
      sourceDdl: new Map([
        ["a", a],
        ["b", b],
      ]),
    },
  );
  const order = p.statements.filter((s) => s.kind === "createTable").map((s) => s.table);
  assert.deepEqual(order, ["b", "a"]);
});

test("建表链 A→B→C 排成 C,B,A", () => {
  const p = plan(
    { columns: [col("a", "id"), col("b", "id"), col("c", "id")] },
    {},
    {
      sourceDdl: new Map([
        ["a", DDL("a", { refs: [{ table: "b", col: "id" }] })],
        ["b", DDL("b", { refs: [{ table: "c", col: "id" }] })],
        ["c", DDL("c")],
      ]),
    },
  );
  assert.deepEqual(
    p.statements.map((s) => s.table),
    ["c", "b", "a"],
  );
});

test("有环 → 保留原顺序并在 notes 里说明", () => {
  const p = plan(
    { columns: [col("a", "id"), col("b", "id")] },
    {},
    {
      sourceDdl: new Map([
        ["a", DDL("a", { refs: [{ table: "b", col: "id" }] })],
        ["b", DDL("b", { refs: [{ table: "a", col: "id" }] })],
      ]),
    },
  );
  assert.deepEqual(
    p.statements.map((s) => s.table),
    ["a", "b"],
  );
  assert.ok(p.notes.some((n) => /环/.test(n)), JSON.stringify(p.notes));
});

test("引用本次不建的表 → 保留原顺序（不排序），notes 里说明", () => {
  const p = plan(
    { columns: [col("a", "id"), col("b", "id")] },
    {},
    {
      sourceDdl: new Map([
        ["a", DDL("a", { refs: [{ table: "ext", col: "id" }] })],
        ["b", DDL("b")],
      ]),
    },
  );
  assert.deepEqual(
    p.statements.map((s) => s.table),
    ["a", "b"],
  );
  assert.ok(p.notes.length > 0, JSON.stringify(p.notes));
});

test("没有 sourceDdl 的表 → 不生成 CREATE，进 skipped 说明", () => {
  const p = plan({ columns: [col("orders", "id")] }, {}, { sourceDdl: new Map() });
  assert.equal(p.statements.length, 0);
  assert.ok(p.skipped.some((s) => s.table === "orders" && /DDL|未取得/.test(s.reason)));
});

// ── 穷举断言：只做加法 ────────────────────────────────────────────
//
// 遍历所有输入组合（两侧表/列/索引/外键的 onlyLeft/onlyRight/changed/same、
// 表空/非空、方向、DDL 有无、AUTO_INCREMENT 有无、外键环/链），把生成的
// 每条语句与每条 skipped 的原因都扫一遍。
// 变异验证：把 ADD COLUMN 改成 MODIFY、或把 ADD INDEX 改成 DROP INDEX 等，
// 这条断言必须变红。

const FORBIDDEN = /\b(DROP|MODIFY|CHANGE|RENAME|TRUNCATE|DELETE|UPDATE)\b/i;

function allPlans() {
  const plans = [];
  const ddlVariants = [
    new Map(),
    new Map([
      ["a", DDL("a", { refs: [{ table: "b", col: "id" }], extra: " AUTO_INCREMENT=99" })],
      ["b", DDL("b", { refs: [{ table: "a", col: "id" }] })],
    ]),
  ];
  const emptiness = [new Map(), new Map([["a", true]]), new Map([["a", false]])];
  const sides = {
    empty: {},
    // ⚠️ 必须有「同一个表、但少几列/少索引/少外键」的**子集**夹具。
    // 2026-11-30 实测：只有 empty / cols / onlyTables 时，两两配对全是
    // 「表只在一侧」→ 只产出 createTable，`addColumn` / `addIndex` /
    // `addForeignKey` 三条分支**一次都没走到**，而穷举断言照样全绿。
    // 那次「把 ADD COLUMN 改成 MODIFY」的变异验证也测不出来 —— 就是缺这个。
    colsSubset: {
      columns: [col("a", "x")],
      indexes: idx("a", "k_x", ["x"]),
      fks: fk("a", "fk_x", ["x"], "b", ["id"]),
    },
    cols: {
      columns: [
        col("a", "x"),
        col("a", "y", "text", { nullable: false }),
        col("a", "z", "int", { nullable: false, default: "1" }),
      ],
      indexes: [...idx("a", "k_x", ["x"]), ...idx("a", "u_y", ["y"], { unique: true }), ...idx("a", "PRIMARY", ["x"])],
      fks: [
        ...fk("a", "fk_x", ["x"], "b", ["id"]),
        ...fk("a", "fk_x2", ["x"], "b", ["id"], { refSchema: "third" }),
      ],
    },
    onlyTables: {
      columns: [col("a", "x"), col("a", "y", "int", { nullable: false }), col("b", "id", "bigint", { pk: true })],
      indexes: idx("b", "k_id", ["id"]),
      fks: fk("b", "fk_id", ["id"], "c", ["id"]),
    },
  };
  for (const [ln, l] of Object.entries(sides)) {
    for (const [rn, r] of Object.entries(sides)) {
      for (const dir of ["leftToRight", "rightToLeft"]) {
        for (const sd of ddlVariants) {
          for (const em of emptiness) {
            plans.push(
              buildSyncPlan({ diff: diffSides(side(l), side(r)), direction: dir, sourceDdl: sd, tableEmptiness: em }),
            );
          }
        }
      }
    }
  }
  return plans;
}

test("穷举：任何输入组合下都不生成 DROP/MODIFY/CHANGE/RENAME/TRUNCATE/DELETE/UPDATE", () => {
  const plans = allPlans();
  assert.ok(plans.length >= 20, `组合太少（${plans.length}）`);
  let total = 0;
  for (const p of plans) {
    for (const s of p.statements) {
      total++;
      assert.doesNotMatch(s.sql, FORBIDDEN, `非法语句: ${s.sql}`);
      assert.ok(["createTable", "addColumn", "addIndex", "addForeignKey"].includes(s.kind), s.kind);
    }
    for (const s of p.skipped) {
      assert.ok(typeof s.reason === "string" && s.reason.length > 0);
    }
  }
  assert.ok(total > 0, "没有生成任何语句 —— 穷举夹具没打中");
});
