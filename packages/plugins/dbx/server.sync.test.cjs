// ── /api/schema-sync/preview 与 /api/schema-sync/execute 契约测试 ──
//
// 两种跑法：
//   · 真进程 + 真引擎 + 两个临时 SQLite 库：方言守卫、缺参、确认守卫，
//     以及「SQLite 不会被结构同步执行」这一条（执行端只认 MySQL）
//   · 进程内：打桩 dbx 引擎与查询通道，验证 plan 装配（SHOW CREATE TABLE /
//     表是否非空 / 方向）与执行语义（**逐条、遇错即停、如实报告**）
//
// 为什么进程内要打桩：`SHOW CREATE TABLE` 只有 MySQL 有，而测试机没有 MySQL。
// 真实 MySQL 的行为放到 05 号票（142 真机验收）。这里验证的是 server 这一层
// 的编排逻辑 —— 「重新生成 plan、不信任前端 SQL」「DDL 来自源库」「遇错即停」
// 这些都是编排，不是 MySQL 语法。
//
// 运行: cd packages/plugins/dbx && node --test server.sync.test.cjs

process.env.DBX_NO_LISTEN = "1";   // 必须在 require server.cjs 之前（见 server.cjs 注释）

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { makeDbFile, startServer, request, call, addSqliteSource } = require("./test-helpers.cjs");

const srv = require("./server.cjs");
const schemaSync = require("./lib/schema-sync.cjs");

const DDL = `
  CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT);
  CREATE TABLE only_left (id INTEGER PRIMARY KEY);
`;

describe("真机（SQLite）：守卫", () => {
  let server;
  let fixture;
  let connA;
  let connB;

  before(async () => {
    fixture = makeDbFile("sync", (db) => db.exec(DDL));
    server = await startServer(fixture.dir);
    connA = await addSqliteSource(server.port, "sync-a", fixture.dbPath);
    connB = await addSqliteSource(server.port, "sync-b", fixture.dbPath);
  });

  after(() => {
    server?.child.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch {}
  });

  // SQLite 的「库」是文件、没有库名概念；结构同步侧要求两侧都选库（只认 MySQL），
  // 所以这里带 database 让请求走到方言守卫那一层。
  const body = () => ({
    left: { connectionId: connA, database: "main" },
    right: { connectionId: connB, database: "main" },
    direction: "leftToRight",
  });

  test("preview：SQLite → ok:false，错误含「只支持 MySQL」", async () => {
    const r = await request(server.port, "POST", "/api/schema-sync/preview", body());
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.error, /只支持 MySQL/);
  });

  test("execute：SQLite → ok:false，错误含「只支持 MySQL」", async () => {
    const r = await request(server.port, "POST", "/api/schema-sync/execute", { ...body(), confirmed: true });
    assert.equal(r.ok, false);
    assert.match(r.error, /只支持 MySQL/);
  });

  test("SQLite 没带库名 → 明确说哪一侧没选数据库（结构同步只认 MySQL，库里要有库名）", async () => {
    const r = await request(server.port, "POST", "/api/schema-sync/preview", {
      left: { connectionId: connA },
      right: { connectionId: connB },
      direction: "leftToRight",
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /左侧没有选择数据库/);
  });

  test("execute：没确认 → 拒绝执行（不需要碰引擎）", async () => {
    const r = await request(server.port, "POST", "/api/schema-sync/execute", body());
    assert.equal(r.ok, false);
    assert.match(r.error, /确认/);
  });

  test("execute：confirmed 不是布尔 true（如字符串 \"true\"）→ 拒绝", async () => {
    const r = await request(server.port, "POST", "/api/schema-sync/execute", { ...body(), confirmed: "true" });
    assert.equal(r.ok, false);
    assert.match(r.error, /确认/);
  });

  test("缺一侧 → 明确说哪一侧没选", async () => {
    const r = await request(server.port, "POST", "/api/schema-sync/preview", {
      left: { connectionId: connA, database: "main" },
      direction: "leftToRight",
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /右侧没有选择连接/);
  });

  test("缺方向 → 明确中文错误", async () => {
    const r = await request(server.port, "POST", "/api/schema-sync/preview", {
      left: { connectionId: connA },
      right: { connectionId: connB },
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /同步方向/);
  });

  test("未知方向 → 明确中文错误", async () => {
    const r = await request(server.port, "POST", "/api/schema-sync/preview", {
      ...body(),
      direction: "sideways",
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /同步方向/);
  });

  test("两侧是同一个库 → ok:false", async () => {
    const r = await request(server.port, "POST", "/api/schema-sync/preview", {
      left: { connectionId: connA, database: "main" },
      right: { connectionId: connA, database: "main" },
      direction: "leftToRight",
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /同一个库/);
  });
});

// ── 进程内：plan 装配与执行语义 ─────────────────────────────────────
//
// 通过 `srv.resolveSyncDeps()` 注入假引擎：
//   · resolveId / connectionDialect —— 两侧都是 MySQL（测试机没有真的 MySQL，
//     也没有可用的连接存储）
//   · channelOf —— SHOW CREATE TABLE / SELECT 1 / 元数据查询的返回
//   · buildDiff —— 直接给出一份差异（只差「表只在源侧」这一路）
//   · execute —— 记录每一次执行、可让第 N 条失败
//
// 被测函数（buildSchemaSyncPlan / executeSchemaSync）是被 require 的**同一个**入口
// —— 下面两个 describe 里的断言都穿过它，而不是穿过一份复刻的编排。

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

const SRC_DDL_A =
  "CREATE TABLE `a` (\n  `id` bigint NOT NULL AUTO_INCREMENT,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB AUTO_INCREMENT=7 DEFAULT CHARSET=utf8";
const SRC_DDL_B =
  "CREATE TABLE `b` (\n  `id` bigint NOT NULL,\n  `a_id` bigint NOT NULL,\n  KEY `ix_a_id` (`a_id`),\n  CONSTRAINT `fk_b_a` FOREIGN KEY (`a_id`) REFERENCES `a` (`id`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8";

function panelTable(rows) {
  const columns = ["Table", "Create Table"];
  return { kind: "table", columns: columns.map((name) => ({ name, type: null })), rows, truncated: false };
}

/**
 * 差异夹具：only_left 只在左侧有（rightToLeft 时「源侧没有独有表」）。
 * 两侧共有表 t（无列差异），所以不会有 ALTER。
 */
function makeDiff() {
  return {
    left: { connectionId: "c1", database: "src", dialect: "mysql", tables: 2, columns: 2 },
    right: { connectionId: "c2", database: "dst", dialect: "mysql", tables: 1, columns: 1 },
    summary: {
      tables: { onlyLeft: 1, onlyRight: 0, changed: 0, same: 0 },
      columns: { onlyLeft: 1, onlyRight: 0, changed: 0 },
      indexes: null,
      foreignKeys: null,
    },
    tables: [
      { name: "t", status: "same", columnCount: { left: 1, right: 1 } },
      {
        name: "only_left",
        status: "onlyLeft",
        columnCount: { left: 1, right: null },
        columns: [{ name: "id", status: "onlyLeft", left: { type: "int", nullable: false, pk: true, default: null } }],
        indexes: [{ name: "PRIMARY", status: "onlyLeft", left: { unique: true, columns: ["id"] } }],
        foreignKeys: [],
      },
    ],
    truncated: false,
    coverage: { indexes: false, foreignKeys: false },
    notes: [],
  };
}

/**
 * 假查询通道：只认两条 SQL（SHOW CREATE TABLE / SELECT 1 ... LIMIT 1）。
 * 参数 `ddl` 决定「源侧有哪些独有表」（键是表名）。非空表的信息用 `notEmpty`。
 */
function fakeChannel(ddl, notEmpty, seen) {
  const runQuery = async (sql) => {
    seen.push(sql);
    let m = /^SHOW CREATE TABLE `([^`]+)`\.`([^`]+)`$/.exec(sql.trim());
    if (m) {
      const name = m[2];
      if (!Object.prototype.hasOwnProperty.call(ddl, name)) {
        return { ok: false, error: `Table '${m[1]}.${name}' doesn't exist` };
      }
      return { ok: true, result: panelTable([[name, ddl[name]]]) };
    }
    m = /^SELECT 1 FROM `([^`]+)`\.`([^`]+)` LIMIT 1$/.exec(sql.trim());
    if (m) {
      const name = m[2];
      return { ok: true, result: panelTable(notEmpty[name] ? [[1]] : []) };
    }
    return { ok: false, error: `假通道没覆盖的 SQL：${sql.slice(0, 120)}` };
  };
  return { runQuery, fetchPage: async () => ({ ok: true, result: { rows: [] } }) };
}

/**
 * 造一份 deps。`spec` 描述「源侧有哪些独有表 + 它们是否非空」。
 *   spec.diff —— 差异夹具（默认 makeDiff()）
 *   spec.ddl  —— 表名 → SHOW CREATE TABLE 原文
 *   spec.notEmpty —— 表名 → 是否有数据
 *   spec.execPlan —— 执行时：第几条失败 / 记录每次执行的 sql
 */
function makeDeps(t, spec) {
  const chanSeen = [];
  const chan = fakeChannel(spec.ddl, spec.notEmpty, chanSeen);
  const execCalls = [];
  const failAt = spec.failAt;
  const deps = {
    resolveId: async (id) => String(id),
    connectionDialect: async (id) => ({ id: String(id), dbType: "mysql", dialect: "mysql" }),
    channelOf: (connectionId, database) => {
      chan.connectionId = connectionId;
      chan.database = database;
      return chan;
    },
    buildDiff: async () => spec.diff,
    execute: async (engine, sql) => {
      const i = execCalls.length;
      execCalls.push({ engine, sql });
      if (failAt !== undefined && i === failAt) {
        throw new Error(`注入的失败（第 ${i + 1} 条）：Duplicate entry`);
      }
      return { affected_rows: 0, execution_time_ms: 3 + i };
    },
  };
  return { deps, execCalls, chanSeen, chan };
}

const mysqlSide = (id, db) => ({ connectionId: id, database: db });
const leftToRight = () => ({ left: mysqlSide("c1", "src"), right: mysqlSide("c2", "dst"), direction: "leftToRight" });

describe("进程内：preview 装配", () => {
  test("leftToRight：源侧的 only_left → CREATE，DDL 是 SHOW CREATE TABLE 原样（AUTO_INCREMENT= 去掉）", async (t) => {
    const { deps } = makeDeps(t, { diff: makeDiff(), ddl: { only_left: SRC_DDL_A }, notEmpty: {} });
    const r = await srv.buildSchemaSyncPlan(leftToRight(), deps);
    assert.equal(r.plan.dialect, "mysql");
    assert.equal(r.plan.sourceTables, 1);
    const creates = r.plan.statements.filter((x) => x.kind === "createTable");
    assert.equal(creates.length, 1);
    assert.equal(creates[0].table, "only_left");
    assert.ok(creates[0].sql.startsWith("CREATE TABLE `a`"), "必须是 SHOW CREATE TABLE 第二列（原样 DDL 的表名）");
    assert.ok(creates[0].sql.includes("ENGINE=InnoDB"), "原样 DDL 的引擎/字符集要保留");
    assert.ok(!/AUTO_INCREMENT=\d+/.test(creates[0].sql), "AUTO_INCREMENT=<数字> 必须去掉");
    assert.equal(creates[0].risk, "safe");
    assert.equal(r.plan.dialect, "mysql");
    assert.ok(Array.isArray(r.plan.notes));
  });

  test("查的是**源侧**：leftToRight → 左连接；rightToLeft → 源侧（右）没有独有表，任何 DDL 都不查", async (t) => {
    // leftToRight
    let m = makeDeps(t, { diff: makeDiff(), ddl: { only_left: SRC_DDL_A }, notEmpty: {} });
    await srv.buildSchemaSyncPlan(leftToRight(), m.deps);
    const show1 = m.chanSeen.filter((q) => q.startsWith("SHOW CREATE TABLE"));
    assert.equal(show1.length, 1);
    assert.equal(m.chan.connectionId, "c1", "SHOW CREATE TABLE 必须打在源侧连接上");
    assert.equal(m.chan.database, "src");

    // rightToLeft：only_left 在左，右侧（源）没有独有表
    m = makeDeps(t, { diff: makeDiff(), ddl: { only_left: SRC_DDL_A }, notEmpty: {} });
    const r = await srv.buildSchemaSyncPlan({ ...leftToRight(), direction: "rightToLeft" }, m.deps);
    assert.equal(m.chanSeen.filter((q) => q.startsWith("SHOW CREATE TABLE")).length, 0);
    assert.equal(r.plan.sourceTables, 0);
    assert.deepEqual(r.plan.statements, []);
  });

  test("判非空用的是 SELECT 1 ... LIMIT 1，不是 TABLE_ROWS", async (t) => {
    const m = makeDeps(t, { diff: makeDiff(), ddl: { only_left: SRC_DDL_A }, notEmpty: {} });
    await srv.buildSchemaSyncPlan(leftToRight(), m.deps);
    assert.ok(m.chanSeen.some((q) => /^SELECT 1 FROM `[^`]+`\.`[^`]+` LIMIT 1$/.test(q.trim())));
    assert.ok(!m.chanSeen.some((q) => /TABLE_ROWS/i.test(q)), "TABLE_ROWS 是估算值，不能用");
  });

  test("非空表也照建，且按外键拓扑序（被引用的 a 在 b 之前）", async (t) => {
    const diff = makeDiff();
    diff.tables.push({ name: "extra", status: "onlyLeft", columnCount: { left: 3, right: null }, columns: [], indexes: [], foreignKeys: [] });
    const { deps } = makeDeps(t, { diff, ddl: { only_left: SRC_DDL_A, extra: SRC_DDL_B }, notEmpty: { only_left: true } });
    const r = await srv.buildSchemaSyncPlan(leftToRight(), deps);
    const creates = r.plan.statements.filter((x) => x.kind === "createTable").map((x) => x.table);
    assert.deepEqual(creates, ["only_left", "extra"], "按名字排是 extra<only_left；拓扑必须让被引用的 a 先建");
  });
});

describe("进程内：execute 语义", () => {
  const specWithTwoTables = () => {
    const diff = makeDiff();
    diff.tables.push({ name: "extra", status: "onlyLeft", columnCount: { left: 3, right: null }, columns: [], indexes: [], foreignKeys: [] });
    return { diff, ddl: { only_left: SRC_DDL_A, extra: SRC_DDL_B }, notEmpty: {} };
  };

  test("逐条执行：每条一个独立调用、不带 use_transaction/continue_on_error、不拼脚本", async (t) => {
    const m = makeDeps(t, specWithTwoTables());
    const r = await srv.executeSchemaSync({ ...leftToRight(), confirmed: true }, m.deps);
    assert.equal(r.result.total, 2);
    assert.equal(r.result.executed.length, 2);
    assert.equal(r.result.stoppedAt, undefined);
    assert.equal(r.result.allOk, true);
    assert.equal(m.execCalls.length, 2, "应逐条调引擎");
    for (const c of m.execCalls) assert.ok(!/;\s*CREATE/i.test(c.sql), "不能把多条拼成一个脚本");
    assert.equal(m.execCalls[0].engine.connectionId, "c2", "执行打在目标侧");
    assert.equal(m.execCalls[0].engine.database, "dst");
    // 拓扑：a 在前
    assert.ok(r.result.executed[0].sql.includes("CREATE TABLE `a`"));
    assert.ok(r.result.executed[1].sql.includes("CREATE TABLE `b`"));
    for (const x of r.result.executed) assert.equal(typeof x.elapsedMs, "number");
  });

  test("重新生成 plan —— 前端回传的 statements / plan 字段被忽略", async (t) => {
    const m = makeDeps(t, { diff: makeDiff(), ddl: { only_left: SRC_DDL_A }, notEmpty: {} });
    const r = await srv.executeSchemaSync(
      {
        ...leftToRight(),
        confirmed: true,
        statements: [{ sql: "DROP TABLE t" }],
        plan: { statements: [{ sql: "DROP TABLE t" }] },
      },
      m.deps,
    );
    assert.equal(m.execCalls.length, 1);
    assert.ok(!/DROP/i.test(m.execCalls[0].sql));
    assert.ok(m.execCalls[0].sql.startsWith("CREATE TABLE `a`"));
    assert.equal(r.result.total, 1);
  });

  test("第 2 条失败 → 停在第 2 条，第 3 条不执行，如实报告", async (t) => {
    const m = makeDeps(t, { ...specWithTwoTables(), failAt: 1 });
    const r = await srv.executeSchemaSync({ ...leftToRight(), confirmed: true }, m.deps);
    // 两条 CREATE（夹具里没有共有表的差异 → 没有 ALTER）
    assert.equal(r.result.total, 2);
    assert.equal(r.result.stoppedAt, 1);
    assert.equal(r.result.executed.length, 2);
    assert.equal(r.result.executed[0].ok, true);
    assert.equal(r.result.executed[1].ok, false);
    assert.match(r.result.executed[1].error, /Duplicate entry/);
    assert.equal(r.result.executed[1].index, 1);
    assert.equal(r.result.allOk, false);
  });

  test("第 1 条就失败 → stoppedAt:0、allOk:false、后面一条都不跑", async (t) => {
    const m = makeDeps(t, { ...specWithTwoTables(), failAt: 0 });
    const r = await srv.executeSchemaSync({ ...leftToRight(), confirmed: true }, m.deps);
    assert.equal(m.execCalls.length, 1);
    assert.equal(r.result.allOk, false);
    assert.equal(r.result.stoppedAt, 0);
    assert.equal(r.result.executed.length, 1);
  });

  test("plan 为空 → 明确拒绝，不是「全部成功」，一条也不执行", async (t) => {
    const m = makeDeps(t, { diff: makeDiff(), ddl: { only_left: SRC_DDL_A }, notEmpty: {} });
    await assert.rejects(
      () => srv.executeSchemaSync({ ...leftToRight(), direction: "rightToLeft", confirmed: true }, m.deps),
      /没有可执行的/,
    );
    assert.equal(m.execCalls.length, 0);
  });

  test("没确认 / confirmed 不是 true → 拒绝且不生成 plan", async (t) => {
    const m = makeDeps(t, { diff: makeDiff(), ddl: { only_left: SRC_DDL_A }, notEmpty: {} });
    for (const confirmed of [undefined, false, "true", 1]) {
      await assert.rejects(
        () => srv.executeSchemaSync({ ...leftToRight(), confirmed }, m.deps),
        /确认/,
      );
    }
    assert.equal(m.chanSeen.length, 0, "确认守卫应在碰引擎之前生效");
  });
});

// ── 引擎回执的翻译：两种「失败会被当成成功」的形状 ──
//
// 2026-11-30 review 抓到：`executeSchemaStatement` 只读 `structuredContent.result`
// （单数）。引擎对多语句返回 `results`（复数）时 `result` 是 undefined →
// 不抛错 → 失败被计成 ok，「遇错即停」就不是硬保证了。

describe("interpretSchemaExecuteResult：回执形状", () => {
  const { interpretSchemaExecuteResult } = srv;

  test("单数 result：正常取出 affected/time", () => {
    const r = interpretSchemaExecuteResult(
      { structuredContent: { result: { affected_rows: 3, execution_time_ms: 7 } } },
      0,
    );
    assert.equal(r.affected_rows, 3);
    assert.equal(r.execution_time_ms, 7);
  });

  test("复数 results：取最后一条", () => {
    const r = interpretSchemaExecuteResult(
      { structuredContent: { results: [
        { affected_rows: 1, execution_time_ms: 2 },
        { affected_rows: 5, execution_time_ms: 9 },
      ] } },
      0,
    );
    assert.equal(r.affected_rows, 5);
  });

  test("复数 results 里有 execution_error → **必须抛**（否则失败被当成成功）", () => {
    assert.throws(
      () => interpretSchemaExecuteResult(
        { structuredContent: { results: [
          { affected_rows: 1, execution_time_ms: 2 },
          { execution_error: true, error_message: "ERROR 1064: 语法错" },
        ] } },
        0,
      ),
      /ERROR 1064/,
      "复数形态下的失败必须抛，不能因为读不到 result 就当成 ok",
    );
  });

  test("空回执（既无 result 也无 results）→ 抛，不猜「应该成功了」", () => {
    assert.throws(
      () => interpretSchemaExecuteResult({ structuredContent: {} }, 0),
      /没有返回执行回执/,
    );
    assert.throws(() => interpretSchemaExecuteResult(undefined, 0), /没有返回执行回执/);
  });
});
