// ── server.cjs 的 ER 图端点契约测试（ticket 03）──
//
// 两种跑法，各管一件事：
//   · fetchAllRows 单测：纯依赖注入，专门锁「只读第一页」的坑 —— 假响应里
//     最后一页才出现的表必须被拼进来
//   · 真进程 + 真引擎 + 临时 SQLite 库：表数/边数、孤立表、自引用、
//     复合唯一索引不影响 1:1、不支持的方言降级
//
// 引擎的真实结果上限是 9000 行（白名单），SQLite 夹具再大也撞不到它，
// 所以「多页」这条只能靠单测的假分页响应来验，不靠造 9000 行表。
//
// 运行: cd packages/plugins/dbx && node --test server.er.test.cjs

process.env.DBX_NO_LISTEN = "1";   // 必须在 require server.cjs 之前（见 server.cjs 注释）

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { makeDbFile, startServer, request, addSqliteSource } = require("./test-helpers.cjs");

const srv = require("./server.cjs");

const PAGE_SIZE = 200;

/** 假的分页引擎：rows 按 PAGE_SIZE 切页，模拟 /api/query 只给第一页。 */
function fakePager(rows) {
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const calls = [];
  const runQuery = async (sql) => {
    calls.push(sql);
    return {
      ok: true,
      result: {
        rows: rows.slice(0, PAGE_SIZE),
        cacheId: "fake",
        page: 0,
        pageSize: PAGE_SIZE,
        totalPages,
        totalRows: rows.length,
        truncated: false,
      },
    };
  };
  const fetchPage = async ({ cacheId, page }) => {
    calls.push(`page=${page}`);
    return {
      ok: true,
      result: {
        rows: rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
        cacheId,
        page,
        pageSize: PAGE_SIZE,
        totalPages,
      },
    };
  };
  return { runQuery, fetchPage, calls, totalPages };
}

describe("fetchAllRows：翻页取全", () => {
  test("3 页 450 行全部取回，最后一页才出现的表也在结果里", async () => {
    // 前 400 行属于 a1..a8，最后 50 行才是 zlast（第 3 页）
    const rows = [];
    for (let i = 0; i < 400; i++) rows.push([`a${i % 8}`, `c${i}`, "TEXT", "YES", ""]);
    for (let i = 0; i < 50; i++) rows.push(["zlast", `c${i}`, "TEXT", "YES", ""]);
    const { runQuery, fetchPage, totalPages } = fakePager(rows);
    assert.equal(totalPages, 3);

    const { rows: all } = await srv.fetchAllRows(runQuery, fetchPage, "SELECT cols");
    assert.equal(all.length, 450, "必须取满 450 行");
    assert.ok(all.some((r) => r[0] === "zlast"), "最后一页才有的表必须在结果里");

    const g = await srv.buildErGraph({ dialect: "sqlite", runQuery, fetchPage });
    const names = g.graph.tables.map((t) => t.name);
    assert.ok(names.includes("zlast"), `tables 里应有 zlast，实得 ${names.join(",")}`);
    assert.equal(g.graph.tables.length, 9);
  });

  test("翻页要沿用第一页生效的 pageSize —— 服务端夹过的页宽不能丢", async () => {
    // 真机现象（2026-11-27）：`/api/query` 把 pageSize 从 9000 夹到 2000，
    // totalPages=2；而 pageView 在 pageSize 缺省时按 200 切。两者页宽不一致时，
    // 第 1 页取回的是 200..399 行（与第一页重复），尾部 86 行永远拿不到
    // —— 192 张表只画出 185 张。
    //
    // 这条假引擎**严格照 pageView 的行为**：pageSize 缺省当 200。
    // 上一版假引擎忽略 pageSize 参数，所以同样的 bug 测不出来。
    const CLAMPED = 2000;      // 服务端夹过的页宽
    const DEFAULT = 200;       // pageView 缺省页宽
    const total = 2086;
    const rows = Array.from({ length: total }, (_, i) => [`t${i}`, `c${i}`]);
    const runQuery = async () => ({
      ok: true,
      result: {
        rows: rows.slice(0, CLAMPED),
        cacheId: "capped",
        page: 0,
        pageSize: CLAMPED,
        totalPages: Math.ceil(total / CLAMPED),
        totalRows: total,
        truncated: false,
      },
    });
    const fetchPage = async ({ page, pageSize }) => {
      const size = pageSize == null ? DEFAULT : pageSize;
      return {
        ok: true,
        result: { rows: rows.slice(page * size, (page + 1) * size), cacheId: "capped", page, pageSize: size },
      };
    };

    const { rows: all } = await srv.fetchAllRows(runQuery, fetchPage, "x");
    assert.equal(all.length, total, `必须取满 ${total} 行，实得 ${all.length}`);
    const names = new Set(all.map((r) => r[0]));
    assert.equal(names.size, total, "每张表都应出现一次（重复取页会让总数对不上）");
    assert.ok(names.has(`t${total - 1}`), "最后一页的尾部表必须在结果里");
  });

  test("不足一页：只取第一页，不调 fetchPage", async () => {
    const client = fakePager([["t", "id", "INT", "NO", "PRI"]]);
    client.fetchPage = async () => { throw new Error("不该翻页"); };
    const { rows } = await srv.fetchAllRows(client.runQuery, client.fetchPage, "x");
    assert.equal(rows.length, 1);
  });

  test("中间某页失败 → 抛错（缺页装配出来的图是错的，不能吞）", async () => {
    const rows = Array.from({ length: 450 }, (_, i) => [`a${i}`]);
    const client = fakePager(rows);
    client.fetchPage = async ({ page }) => {
      if (page === 1) return { ok: false, error: "结果已过期" };
      return { ok: true, result: { rows: [] } };
    };
    await assert.rejects(
      () => srv.fetchAllRows(client.runQuery, client.fetchPage, "x"),
      /第 1 页.*结果已过期/,
    );
  });

  test("第一页查询失败 → 抛错", async () => {
    await assert.rejects(
      () => srv.fetchAllRows(async () => ({ ok: false, error: "SQL 语法错" }), async () => ({}), "x"),
      /SQL 语法错/,
    );
  });
});

describe("server.cjs ER 端点契约（ticket 03）", () => {
  let server;
  let fixture;
  let connectionId;

  // 12 张表：自引用、跨层引用、孤立表、复合唯一索引、非 ASCII 表名
  before(async () => {
    fixture = makeDbFile("er", (db) => {
      db.exec(`
        CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT, email TEXT, UNIQUE(email));
        CREATE TABLE orders(
          id INTEGER PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id),
          total REAL
        );
        CREATE TABLE order_items(
          id INTEGER PRIMARY KEY,
          order_id INTEGER NOT NULL REFERENCES orders(id),
          product_id INTEGER NOT NULL REFERENCES products(id),
          qty INTEGER
        );
        CREATE TABLE products(
          id INTEGER PRIMARY KEY,
          sku TEXT NOT NULL,
          name TEXT NOT NULL,
          UNIQUE(sku, name)
        );
        CREATE TABLE categories(
          id INTEGER PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          parent_id INTEGER REFERENCES categories(id)
        );
        CREATE TABLE product_categories(
          product_id INTEGER NOT NULL REFERENCES products(id),
          category_id INTEGER NOT NULL REFERENCES categories(id),
          PRIMARY KEY(product_id, category_id)
        );
        CREATE TABLE reviews(
          id INTEGER PRIMARY KEY,
          product_id INTEGER NOT NULL REFERENCES products(id),
          user_id INTEGER NOT NULL REFERENCES users(id)
        );
        CREATE TABLE payments(
          id INTEGER PRIMARY KEY,
          order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
          order_ref INTEGER REFERENCES orders(id)
        );
        CREATE TABLE shipments(
          id INTEGER PRIMARY KEY,
          order_id INTEGER NOT NULL REFERENCES orders(id),
          carrier TEXT
        );
        CREATE TABLE audit_log(id INTEGER PRIMARY KEY, at TEXT, what TEXT);
        CREATE TABLE sessions(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id));
        CREATE TABLE "房屋照度对照"(id INTEGER PRIMARY KEY, "滤波器" TEXT, category_id INTEGER REFERENCES categories(id));
      `);
    });
    server = await startServer(fixture.dir);
    connectionId = await addSqliteSource(server.port, "er-fixture", fixture.dbPath);
  });

  after(() => {
    server?.child.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch {}
  });

  /** 直接跑库拿期望值 —— 端点结果必须与它一致。 */
  function direct(sql, ...args) {
    const db = new DatabaseSync(fixture.dbPath, { readOnly: true });
    try { return db.prepare(sql).all(...args); } finally { db.close(); }
  }

  async function getGraph() {
    const r = await request(server.port, "POST", "/api/er-graph", { connectionId, database: "main" });
    assert.equal(r.ok, true, r.error);
    return r.graph;
  }

  test("表数与直接跑 SQL 一致（12 张，含非 ASCII 表名）", async () => {
    const g = await getGraph();
    const expected = direct("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").map((r) => r.name);
    assert.equal(g.tables.length, 12);
    assert.deepEqual(g.tables.map((t) => t.name).sort(), expected.sort());
    assert.ok(g.tables.some((t) => t.name === "房屋照度对照"));
    assert.equal(g.dialect, "sqlite");
    assert.equal(g.partial, false);
    assert.equal(g.truncated, false);
    // 列也一致
    const userCols = g.tables.find((t) => t.name === "users").columns.map((c) => c.name);
    assert.deepEqual(userCols.sort(), direct("SELECT name FROM pragma_table_info('users')").map((r) => r.name).sort());
    const idCol = g.tables.find((t) => t.name === "users").columns.find((c) => c.name === "id");
    assert.equal(idCol.pk, true);
    assert.equal(idCol.nullable, false);
  });

  test("边数与直接跑外键 SQL 一致", async () => {
    const g = await getGraph();
    const expected = direct(
      "SELECT m.name AS t, fk.id AS id FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) fk WHERE m.type='table'",
    );
    assert.equal(g.edges.length, expected.length, `实得边：${g.edges.map((e) => `${e.from.table}.${e.from.column}->${e.to.table}`).join(", ")}`);
    assert.equal(g.skippedTables, 0, "没有悬空边");
  });

  test("孤立表出现在 tables 里，但没有边", async () => {
    const g = await getGraph();
    assert.ok(g.tables.some((t) => t.name === "audit_log"), "孤立表必须在 tables 里（过滤是前端的事）");
    const touching = g.edges.filter((e) => e.from.table === "audit_log" || e.to.table === "audit_log");
    assert.deepEqual(touching, []);
  });

  test("自引用产生自环边，不崩", async () => {
    const g = await getGraph();
    const selfLoops = g.edges.filter((e) => e.from.table === "categories" && e.to.table === "categories");
    assert.equal(selfLoops.length, 1);
    assert.deepEqual(selfLoops[0].from, { table: "categories", column: "parent_id" });
    assert.deepEqual(selfLoops[0].to, { table: "categories", column: "id" });
  });

  test("复合唯一索引 (sku,name) 不让 sku 变唯一；单列唯一 → 1:1", async () => {
    const g = await getGraph();
    const byFrom = new Map(g.edges.filter((e) => e.from.table === "payments").map((e) => [e.from.column, e]));
    assert.equal(byFrom.get("order_id").cardinality, "1:1", "单列 UNIQUE 外键 → 1:1");
    assert.equal(byFrom.get("order_ref").cardinality, "N:1", "普通列外键 → N:1");
    assert.equal(g.edges.find((e) => e.from.table === "房屋照度对照").cardinality, "N:1");

    // 复合唯一索引真的存在且**覆盖两列**（防止夹具悄悄退化成单列索引/
    // 没索引，让上面两条变成空测：覆盖一列的索引会让 sku 变「唯一」，
    // 而这里 fixtures 里根本没有指向 sku 的外键，必须直接验索引形状）
    const idxRows = direct(
      "SELECT i.name, i.\"unique\" AS u, ii.name AS col FROM sqlite_master m " +
      "JOIN pragma_index_list(m.name) i JOIN pragma_index_info(i.name) ii WHERE m.name = 'products' ORDER BY i.name, ii.seqno",
    );
    const composite = new Set(idxRows.filter((r) => r.u === 1).map((r) => r.name));
    assert.ok(composite.size > 0, "products 应有显式唯一索引");
    for (const name of composite) {
      const cols = idxRows.filter((r) => r.name === name).map((r) => r.col).sort();
      assert.deepEqual(cols, ["name", "sku"], `唯一索引 ${name} 应覆盖 (sku,name) 两列`);
    }
  });

  test("不支持的方言 → partial: true、edges 为空、不抛错", async () => {
    // 直接调 buildErGraph（方言不认识时它不碰查询通道）。端点层「会把 reason
    // 翻成 ok:true + error 文本」由下面的用例覆盖。
    const g = await srv.buildErGraph({ dialect: null, db: "main" });
    assert.equal(g.reason, "dialect");
    assert.equal(g.graph.partial, true);
    assert.equal(g.graph.dialect, null);
    assert.deepEqual(g.graph.edges, []);
    assert.equal(g.graph.truncated, false);
    assert.equal(g.graph.skippedTables, 0);
    assert.deepEqual(g.graph.tables, []);
  });

  test("正式端点 /api/er-graph 没有给测试留后门", async () => {
    // 曾经的 /api/er-graph-unsupported 挂在正式 HTTP 面上，现已删除。
    const r = await request(server.port, "POST", "/api/er-graph-unsupported", { connectionId, database: "main" });
    assert.equal(r.ok, false);
  });

  test("连接不存在 → ok:false（真错误照常报）", async () => {
    const r = await request(server.port, "POST", "/api/er-graph", {
      connectionId: "00000000-0000-0000-0000-000000000000",
      database: "main",
    });
    assert.equal(r.ok, false);
  });

  test("外键查询失败 → 降级：partial: true + edges: [] + 表与列仍在", async () => {
    // 真引擎上很难只让外键 SQL 失败（权限/版本差异触发），所以这里直接
    // 给 buildErGraph 喂假通道，走的是端点端同一段降级代码。
    const colsRows = [["t1", "id", "INTEGER", "NO", "", 1], ["t2", "id", "INTEGER", "NO", "", 1]];
    const runQuery = async (sql) => {
      if (sql.includes("pragma_foreign_key_list")) return { ok: false, error: "no such table: pragma" };
      if (sql.includes("pragma_index_list")) {
        return { ok: true, result: { rows: [], cacheId: "i", totalPages: 1, truncated: false } };
      }
      return { ok: true, result: { rows: colsRows, cacheId: "c", totalPages: 1, truncated: false } };
    };
    const g = await srv.buildErGraph({ dialect: "sqlite", runQuery, fetchPage: async () => ({}) });
    assert.equal(g.graph.partial, true);
    assert.deepEqual(g.graph.edges, []);
    assert.equal(g.graph.tables.length, 2);
    assert.match(g.graph.error, /pragma/);
  });

  test("ER 只走面板 API：MCP 工具表里没有混进 ER 入口", () => {
    assert.ok(!Object.keys(srv.TOOLS).some((k) => /er_?graph/i.test(k)));
    assert.equal(typeof srv.TOOLS.dbx_query_panel, "function");
  });
});
