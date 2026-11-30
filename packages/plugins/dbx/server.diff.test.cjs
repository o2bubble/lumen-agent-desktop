// ── /api/schema-diff 契约测试 ──────────────────────────────────────
//
// 三种跑法：
//   · 真进程 + 真引擎 + 两个临时 SQLite 库：表/列/索引/外键的真实差异
//   · 真进程：参数与守卫（同库、连接不存在、缺参数）
//   · 进程内 buildSchemaDiff + 假通道：降级（索引查询失败）与截断
//     —— 这两条在真引擎里造不出来（SQLite 夹具撞不到 9000 行，也没法让某条
//     系统查询失败），只能靠注入
//
// 运行: cd packages/plugins/dbx && node --test server.diff.test.cjs

process.env.DBX_NO_LISTEN = "1";   // 必须在 require server.cjs 之前（见 server.cjs 注释）

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { makeDbFile, startServer, request, addSqliteSource } = require("./test-helpers.cjs");

const srv = require("./server.cjs");

const LEFT_DDL = `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT DEFAULT 'x',
    age INTEGER
  );
  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    total REAL
  );
  CREATE TABLE only_a (id INTEGER PRIMARY KEY);
  CREATE TABLE products (id INTEGER PRIMARY KEY, sku TEXT, name TEXT);
  CREATE INDEX ix_sku ON products(sku);
  CREATE UNIQUE INDEX ix_name ON products(name);
  CREATE TABLE fk_target_a (id INTEGER PRIMARY KEY);
  CREATE TABLE fk_holder (id INTEGER PRIMARY KEY, ref_x INTEGER REFERENCES users(id));
`;

const RIGHT_DDL = `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT,
    email TEXT DEFAULT 'y',
    age INTEGER NOT NULL,
    nick TEXT
  );
  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    total REAL
  );
  CREATE TABLE only_b (id INTEGER PRIMARY KEY);
  CREATE TABLE products (id INTEGER PRIMARY KEY, sku TEXT, name TEXT);
  CREATE UNIQUE INDEX ix_sku ON products(sku);
  CREATE INDEX ix_new ON products(id);
  CREATE TABLE fk_target_b (id INTEGER PRIMARY KEY);
  CREATE TABLE fk_holder (id INTEGER PRIMARY KEY, ref_x INTEGER REFERENCES fk_target_b(id));
`;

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

describe("真机：两个 SQLite 库的差异", () => {
  let server;
  let fixtureA;
  let fixtureB;
  let connA;
  let connB;

  before(async () => {
    fixtureA = makeDbFile("diff-a", (db) => db.exec(LEFT_DDL));
    fixtureB = makeDbFile("diff-b", (db) => db.exec(RIGHT_DDL));
    // 数据目录用 A 目录下的子目录：插件会把 dbx.db 写进来，不能污染仓库 .data/
    server = await startServer(fixtureA.dir);
    connA = await addSqliteSource(server.port, "diff-a", fixtureA.dbPath);
    connB = await addSqliteSource(server.port, "diff-b", fixtureB.dbPath);
  });

  after(() => {
    server?.child.kill();
    for (const f of [fixtureA, fixtureB]) {
      try { fs.rmSync(f.dir, { recursive: true, force: true }); } catch {}
    }
  });

  async function getDiff(left = { connectionId: connA }, right = { connectionId: connB }) {
    const r = await request(server.port, "POST", "/api/schema-diff", { left, right });
    assert.equal(r.ok, true, r.error);
    return r.diff;
  }

  test("表级：仅左 2 / 仅右 2 / 有差异 3 / 相同 1", async () => {
    const d = await getDiff();
    assert.deepEqual(d.summary.tables, { onlyLeft: 2, onlyRight: 2, changed: 3, same: 1 });
    assert.equal(tableOf(d, "users").status, "changed");
    assert.equal(tableOf(d, "orders").status, "same");
    assert.equal(tableOf(d, "only_a").status, "onlyLeft");
    assert.equal(tableOf(d, "only_b").status, "onlyRight");
    assert.equal(tableOf(d, "products").status, "changed");
    assert.equal(tableOf(d, "fk_holder").status, "changed");
    assert.equal(d.coverage.indexes, true);
    assert.equal(d.coverage.foreignKeys, true);
    assert.equal(d.truncated, false);
    // 两侧概览
    assert.equal(d.left.tables, 6);
    assert.equal(d.right.tables, 6);
    assert.equal(d.left.dialect, "sqlite");
  });

  test("列级：可空性、默认值、新增列都能报出来", async () => {
    const d = await getDiff();
    const users = tableOf(d, "users");
    assert.equal(users.status, "changed");
    assert.deepEqual(users.columnCount, { left: 4, right: 5 });
    assert.deepEqual(itemOf(users.columns, "name").fields, ["nullable"], "TEXT NOT NULL → TEXT");
    assert.deepEqual(itemOf(users.columns, "email").fields, ["default"], "默认值 'x' → 'y'");
    assert.deepEqual(itemOf(users.columns, "age").fields, ["nullable"], "INTEGER → INTEGER NOT NULL");
    assert.equal(itemOf(users.columns, "id").status, "same");
    const nick = itemOf(users.columns, "nick");
    assert.equal(nick.status, "onlyRight");
    assert.equal(nick.left, undefined);
    // 列汇总：only_a + fk_target_a 各 1 列；only_b + fk_target_b + users.nick
    assert.deepEqual(d.summary.columns, { onlyLeft: 2, onlyRight: 3, changed: 3 });
  });

  test("列级：SQLite 的 NOT NULL 判对（不能把可空列报成 NOT NULL）", async () => {
    const d = await getDiff();
    const users = tableOf(d, "users");
    // 左侧 name 是 NOT NULL；右侧是 TEXT（可空）→ nullable 变化
    assert.equal(itemOf(users.columns, "name").left.nullable, false);
    assert.equal(itemOf(users.columns, "name").right.nullable, true);
    // 左侧 age 可空、右侧 NOT NULL
    assert.equal(itemOf(users.columns, "age").left.nullable, true);
    assert.equal(itemOf(users.columns, "age").right.nullable, false);
  });

  test("索引级：同一张表上的增删与唯一性变化", async () => {
    const d = await getDiff();
    const products = tableOf(d, "products");
    assert.equal(itemOf(products.indexes, "ix_name").status, "onlyLeft");
    assert.equal(itemOf(products.indexes, "ix_new").status, "onlyRight");
    assert.deepEqual(itemOf(products.indexes, "ix_sku").fields, ["unique"]);
    assert.deepEqual(itemOf(products.indexes, "ix_sku").left, { unique: false, columns: ["sku"] });
    assert.deepEqual(itemOf(products.indexes, "ix_sku").right, { unique: true, columns: ["sku"] });
    assert.deepEqual(d.summary.indexes, { onlyLeft: 1, onlyRight: 1, changed: 1 });
  });

  test("外键级：约束名相同但目标表不同 → changed/target", async () => {
    const d = await getDiff();
    const holder = tableOf(d, "fk_holder");
    const fk = holder.foreignKeys.find((x) => x.status === "changed");
    assert.ok(fk, `应有一条改过的外键：${JSON.stringify(holder.foreignKeys)}`);
    assert.deepEqual(fk.fields, ["target"]);
    assert.equal(fk.left.refTable, "users");
    assert.equal(fk.right.refTable, "fk_target_b");
    assert.deepEqual(d.summary.foreignKeys, { onlyLeft: 0, onlyRight: 0, changed: 1 });
  });

  test("两侧都选同一个库 → ok:false", async () => {
    const r = await request(server.port, "POST", "/api/schema-diff", {
      left: { connectionId: connA },
      right: { connectionId: connA },
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /同一个库/);
  });

  test("SQLite 同一连接、一侧带 main 一侧不带 → 仍然判为同一个库", async () => {
    const r = await request(server.port, "POST", "/api/schema-diff", {
      left: { connectionId: connA, database: "main" },
      right: { connectionId: connA },
    });
    assert.equal(r.ok, false, "SQLite 的库是文件，库名不构成区分");
    assert.match(r.error, /同一个库/);
  });

  test("连接不存在 / 缺一侧 → ok:false 且指得出是哪一侧", async () => {
    const bad = await request(server.port, "POST", "/api/schema-diff", {
      left: { connectionId: "00000000-0000-0000-0000-000000000000" },
      right: { connectionId: connB },
    });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /左/);

    const missing = await request(server.port, "POST", "/api/schema-diff", {
      left: { connectionId: connA },
    });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /右侧没有选择连接/);
  });
});

// ── 进程内：降级与截断（真引擎造不出来的两种）────────────────────
//
// 假的查询通道：按 SQL 内容判断这是哪一条（列 / 外键 / 索引），返回预设行。
// 注意假响应必须**照真实形状**：rows 是数组、带 cacheId/totalPages/pageSize。
const IDX_SQL_RE = /index_list|STATISTICS/i;
const FK_SQL_RE = /foreign_key_list|KEY_COLUMN_USAGE/i;

function fakeChannel({ columnRows = [], fkRows = [], indexRows = [], truncated = false, failIndexes = false, failFks = false }) {
  const pager = (rows, isTruncated = false) => ({
    runQuery: async () => ({
      ok: true,
      result: {
        rows: rows.slice(),
        cacheId: "c",
        page: 0,
        pageSize: 2000,
        totalPages: 1,
        totalRows: rows.length,
        truncated: isTruncated,
      },
    }),
    fetchPage: async () => ({ ok: true, result: { rows: [] } }),
  });
  return {
    runQuery: async (sql) => {
      const ch = IDX_SQL_RE.test(sql) ? "idx" : FK_SQL_RE.test(sql) ? "fk" : "col";
      if (ch === "idx" && failIndexes) return { ok: false, error: "no such table: STATISTICS" };
      if (ch === "fk" && failFks) return { ok: false, error: "no such table: foreign_key_list" };
      const rows = ch === "idx" ? indexRows : ch === "fk" ? fkRows : columnRows;
      return pager(rows, ch === "col" && truncated).runQuery(sql);
    },
    fetchPage: async () => ({ ok: true, result: { rows: [] } }),
  };
}

const colRow = (table, name, opts = {}) => [
  table,
  name,
  opts.type ?? "int",
  opts.nullable === false ? "NO" : "YES",
  opts.pk ? "PRI" : "",
  opts.pk ? 1 : 0,
  "",
  opts.dflt ?? null,
];
const idxRow = (table, name, nonUnique, column, seq = 1) => [table, name, nonUnique, column, seq];

describe("进程内：降级与截断", () => {
  const side = (name) => ({ connectionId: name, database: null, dialect: "sqlite" });

  test("索引查询失败 → coverage.indexes=false、summary.indexes=null、notes 明说", async () => {
    const diff = await srv.buildSchemaDiff({
      left: side("a"),
      right: side("b"),
      channelOf: (id) =>
        fakeChannel({
          columnRows: [colRow("t", "id", { pk: true })],
          indexRows: id === "a" ? [idxRow("t", "ix", 1, "id")] : [],
          failIndexes: id === "b",
        }),
    });
    assert.equal(diff.coverage.indexes, false);
    assert.equal(diff.coverage.foreignKeys, true);
    assert.equal(diff.summary.indexes, null, "没取到必须是 null，不能是 0 差异");
    assert.ok(diff.notes.some((n) => /右侧索引信息获取失败/.test(n)), diff.notes.join(" | "));
    // 索引差异不能报出来（否则会把「查询失败」显示成「左边多一个索引」）
    assert.equal(diff.tables.length, 1);
    assert.equal(diff.tables[0].status, "same");
    assert.equal(diff.tables[0].indexes, undefined);
  });

  test("外键查询失败 → 只降级外键，索引照比", async () => {
    const diff = await srv.buildSchemaDiff({
      left: side("a"),
      right: side("b"),
      channelOf: () =>
        fakeChannel({
          columnRows: [colRow("t", "id", { pk: true })],
          indexRows: [],
          failFks: true,
        }),
    });
    assert.equal(diff.coverage.foreignKeys, false);
    assert.equal(diff.coverage.indexes, true);
    assert.equal(diff.summary.foreignKeys, null);
    assert.ok(diff.summary.indexes);
    assert.ok(diff.notes.some((n) => /外键信息获取失败/.test(n)));
  });

  test("列被截断 → truncated:true + notes 里有「可能不完整」", async () => {
    const diff = await srv.buildSchemaDiff({
      left: side("a"),
      right: side("b"),
      channelOf: () => fakeChannel({ columnRows: [colRow("t", "id", { pk: true })], truncated: true }),
    });
    assert.equal(diff.truncated, true);
    assert.ok(diff.notes.some((n) => /截断/.test(n)), diff.notes.join(" | "));
  });

  test("PG → notes 里明说「暂不比较主键」", async () => {
    const diff = await srv.buildSchemaDiff({
      left: { connectionId: "a", database: "shop", dialect: "pg" },
      right: { connectionId: "b", database: "shop", dialect: "pg" },
      channelOf: () => fakeChannel({ columnRows: [colRow("t", "id", { pk: true })] }),
    });
    assert.ok(diff.notes.some((n) => /PG 暂不比较主键/.test(n)), diff.notes.join(" | "));
  });
});
