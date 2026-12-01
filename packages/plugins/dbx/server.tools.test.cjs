// ── AI 工具（/__mcp 的 TOOLS）契约测试 ──────────────────────────────
//
// 覆盖 spec P1 / P2 / D7 的四件事：
//   · dbx_query_batch 的 `useTransaction`（默认 false —— 保持现行为）
//   · 新增 dbx_schema_diff（复用 buildSchemaDiff，真机两个 SQLite 库）
//   · 新增 dbx_schema_sync（默认 dryRun，只生成不执行；执行走的是已经
//     覆盖过的 buildSchemaSyncPlan/executeSchemaSync，这里只验证工具层的默认值
//     与描述守卫，进程内打桩 deps）
//   · 移除 dbx_remove_source / dbx_get_schema_context（/__mcp 返回 unknown tool）
//
// 外加全程防漂移的那条：**plugin.json 声明给宿主的工具清单必须与 server.cjs
// 的 TOOLS 实现完全一致** —— 两处不一致时宿主会说「有这个工具」但调用返回
// unknown，没有断言就发现不了（本票重点）。
//
// 运行: cd packages/plugins/dbx && node --test server.tools.test.cjs

process.env.DBX_NO_LISTEN = "1";   // 必须在 require server.cjs 之前（见 server.cjs 注释）

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { makeDbFile, startServer, mcp, addSqliteSource } = require("./test-helpers.cjs");

const srv = require("./server.cjs");

/** 从连接里读一张表的所有行（用来验证「回滚了没有」「结构变了没有」）。 */
function rowsOf(dbPath, sql) {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

function tableNames(dbPath) {
  return rowsOf(dbPath, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((r) => r.name);
}

// ── 真机：一个 SQLite 库，覆盖 batch 事务 / schema_diff / 移除工具 ─────────

const DDL = `
  CREATE TABLE t_write (id INTEGER PRIMARY KEY, note TEXT);
  INSERT INTO t_write(id, note) VALUES (1, 'seed');

  CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);
  CREATE TABLE only_a (id INTEGER PRIMARY KEY);
`;

describe("真机（SQLite）：dbx_query_batch 的事务开关", () => {
  let server;
  let fixture;
  let conn;

  before(async () => {
    fixture = makeDbFile("tools-batch", (db) => db.exec(DDL));
    server = await startServer(fixture.dir);
    conn = await addSqliteSource(server.port, "tools-batch", fixture.dbPath);
  });

  after(() => {
    server?.child.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch {}
  });

  // 第 1 条必然成功、第 2 条必然失败（引用不存在的表）的修复脚本。
  const repair = [
    "UPDATE t_write SET note = 'changed' WHERE id = 1",
    "UPDATE no_such_table SET note = 'boom' WHERE id = 1",
  ];

  test("useTransaction: true + 第 2 条失败 → 第 1 条已回滚（查库确认）", async () => {
    const r = await mcp(server.port, "dbx_query_batch", {
      connectionId: conn,
      statements: repair,
      useTransaction: true,
    });
    // 工具把引擎的失败原样抛出（ok:false）—— 重点不是这个错误，而是库里的状态
    assert.equal(r.ok, false, `这条失败脚本不应整体成功：${JSON.stringify(r)}`);
    const note = rowsOf(fixture.dbPath, "SELECT note FROM t_write WHERE id = 1")[0]?.note;
    assert.equal(note, "seed", "第 1 条应随事务回滚，库里的值必须还是 seed");
  });

  test("不传 useTransaction → 保持现行为（第 1 条**不**回滚）", async () => {
    // 先把值复位，避免依赖上一条的结果
    const { DatabaseSync: DS } = require("node:sqlite");
    const db = new DS(fixture.dbPath);
    db.exec("UPDATE t_write SET note = 'seed' WHERE id = 1");
    db.close();

    // 不带 continueOnError：引擎遇错即停，但整体仍返回 ok:true、第 2 条标 failed。
    // **判据只看库里的状态**，不看工具回执（回执成败不是这条要防的回归）。
    await mcp(server.port, "dbx_query_batch", {
      connectionId: conn,
      statements: repair,
    });
    const note = rowsOf(fixture.dbPath, "SELECT note FROM t_write WHERE id = 1")[0]?.note;
    assert.equal(note, "changed", "默认不带事务：第 1 条应已生效（防止被误改成默认开）");
  });
});

describe("真机（SQLite）：dbx_schema_diff 复用 buildSchemaDiff", () => {
  let server;
  let fixtureA;
  let fixtureB;
  let connA;
  let connB;

  const LEFT = `
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE only_a (id INTEGER PRIMARY KEY);
  `;
  const RIGHT = `
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT);
    CREATE TABLE only_b (id INTEGER PRIMARY KEY);
  `;

  before(async () => {
    fixtureA = makeDbFile("tools-diff-a", (db) => db.exec(LEFT));
    fixtureB = makeDbFile("tools-diff-b", (db) => db.exec(RIGHT));
    server = await startServer(fixtureA.dir);
    connA = await addSqliteSource(server.port, "tools-diff-a", fixtureA.dbPath);
    connB = await addSqliteSource(server.port, "tools-diff-b", fixtureB.dbPath);
  });

  after(() => {
    server?.child.kill();
    for (const f of [fixtureA, fixtureB]) {
      try { fs.rmSync(f.dir, { recursive: true, force: true }); } catch {}
    }
  });

  test("两个临时 SQLite 库 → 返回正确的表级差异", async () => {
    const r = await mcp(server.port, "dbx_schema_diff", {
      left: { connectionId: connA },
      right: { connectionId: connB },
    });
    assert.equal(r.ok, true, r.error);
    // dbx_schema_diff 的 text = 小结几行 + 单行 JSON（最后一行）；按行首 `{` 取
    const jsonLine = r.text.split("\n").find((l) => l.startsWith("{"));
    assert.ok(jsonLine, `text 里应有一行 JSON：${r.text.slice(0, 200)}`);
    assert.match(r.text.split("\n")[0], /结构对比/, "首行应是人读的小结");
    const diff = JSON.parse(jsonLine);
    assert.deepEqual(diff.summary.tables, { onlyLeft: 1, onlyRight: 1, changed: 1, same: 0 });
    const users = diff.tables.find((t) => t.name === "users");
    assert.equal(users.status, "changed");
    assert.ok(users.columns.some((c) => c.name === "email" && c.status === "onlyRight"));
    assert.equal(diff.left.dialect, "sqlite");
  });

  test("同一侧连同一个库 → 明确报错（不返回一份全 same 的假差异）", async () => {
    const r = await mcp(server.port, "dbx_schema_diff", {
      left: { connectionId: connA },
      right: { connectionId: connA },
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /同一个库/);
  });
});

describe("真机（SQLite）：被移除的工具返回 unknown tool", () => {
  let server;
  let fixture;

  before(async () => {
    fixture = makeDbFile("tools-removed", (db) => db.exec("CREATE TABLE x(id INTEGER PRIMARY KEY)"));
    server = await startServer(fixture.dir);
  });

  after(() => {
    server?.child.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch {}
  });

  test("dbx_remove_source → unknown tool（不是崩溃）", async () => {
    const r = await mcp(server.port, "dbx_remove_source", { connectionId: "whatever" });
    assert.deepEqual(r, { ok: false, error: "unknown tool: dbx_remove_source" });
  });

  test("dbx_get_schema_context → unknown tool（不是崩溃）", async () => {
    const r = await mcp(server.port, "dbx_get_schema_context", { connectionId: "whatever" });
    assert.deepEqual(r, { ok: false, error: "unknown tool: dbx_get_schema_context" });
  });
});

// ── 进程内：dbx_schema_sync 的 dryRun 默认值（打桩 deps，不需要真 MySQL）──
//
// 结构同步只认 MySQL，测试机没有 MySQL；执行语义（逐条、遇错即停）已由
// server.sync.test.cjs 覆盖。这里只验证「工具层把 dryRun 的默认值用对了没有」
// —— 默认只生成、不调 execute；显式 dryRun:false 才执行。

describe("进程内：dbx_schema_sync 默认 dryRun", () => {
  // 一份最小的 plan 依赖：buildDiff 给出「左独有一张表」，channelOf 给假 SHOW CREATE。
  function fakeDeps() {
    const calls = { execute: [] };
    const diff = {
      tables: [{ name: "only_src", status: "onlyLeft" }],
      notes: [],
    };
    return {
      calls,
      deps: {
        resolveId: async (x) => x,
        connectionDialect: async (x) => ({ id: x, dbType: "mysql", dialect: "mysql" }),
        buildDiff: async () => diff,
        channelOf: () => ({
          runQuery: async (sql) => {
            if (/SHOW CREATE TABLE/i.test(sql)) {
              return { ok: true, result: { rows: [["only_src", "CREATE TABLE `only_src` (`id` int)"]] } };
            }
            return { ok: true, result: { rows: [] } }; // 判空：无行 = 空表
          },
          fetchPage: async () => ({ ok: true, result: { rows: [] } }),
        }),
        execute: async (_engine, sql) => {
          calls.execute.push(sql);
          return { execution_time_ms: 1 };
        },
      },
    };
  }

  const args = {
    left: { connectionId: "L", database: "db_l" },
    right: { connectionId: "R", database: "db_r" },
    direction: "leftToRight",
  };

  test("不传 dryRun → 只返回语句，不调用 execute（默认不执行）", async () => {
    const { deps, calls } = fakeDeps();
    const r = await srv.runSchemaSyncTool(args, deps);
    assert.equal(r.executed, undefined, "dryRun 不应该执行任何语句");
    assert.ok(Array.isArray(r.plan?.statements) && r.plan.statements.length >= 1, "应返回要执行的语句");
    assert.equal(calls.execute.length, 0, "默认 dryRun：一条都不应执行");
    assert.match(r.note, /dryRun|不可回滚/);
  });

  test("dryRun: true 显式传 → 同样只生成不执行", async () => {
    const { deps, calls } = fakeDeps();
    const r = await srv.runSchemaSyncTool({ ...args, dryRun: true }, deps);
    assert.equal(calls.execute.length, 0);
    assert.ok(r.plan?.statements.length >= 1);
  });

  test("dryRun: false → 真的执行（调 execute），并回传执行结果", async () => {
    const { deps, calls } = fakeDeps();
    const r = await srv.runSchemaSyncTool({ ...args, dryRun: false }, deps);
    assert.equal(calls.execute.length, r.result.total);
    assert.equal(r.result.allOk, true);
  });

  test("dryRun 传字符串 \"false\" 不算显式关闭 → 仍然只生成（严格 === false）", async () => {
    const { deps, calls } = fakeDeps();
    const r = await srv.runSchemaSyncTool({ ...args, dryRun: "false" }, deps);
    assert.equal(calls.execute.length, 0, "只有布尔 false 才执行；字符串须按「不执行」处理");
    assert.ok(r.plan?.statements.length >= 1);
  });
});

// ── 防漂移：plugin.json 与 server.cjs 的工具清单必须一致 ────────────────

describe("工具清单一致性（本票重点）", () => {
  function declaredInPluginJson() {
    const pj = JSON.parse(fs.readFileSync(path.join(__dirname, "plugin.json"), "utf8"));
    const list = pj?.contributes?.mcpTools;
    assert.ok(Array.isArray(list), "plugin.json 的 contributes.mcpTools 必须是数组");
    return list.map((t) => t.name).sort();
  }

  test("plugin.json 声明的工具 == server.cjs 的 AI_TOOLS（双向，缺一或多一都红）", () => {
    const declared = declaredInPluginJson();
    const implemented = [...srv.AI_TOOLS].sort();
    assert.deepEqual(
      declared,
      implemented,
      "plugin.json 与 server.cjs 的工具清单不一致 —— 宿主会说「有这个工具」但调用返回 unknown（或反之）",
    );
  });

  // 防止「只删了一处」：plugin.json 删了、server.cjs 还留着 → 幽灵工具；
  // 或者 AI_TOOLS 删了、TOOLS 还留着 → 仍可能被面板端点误用。
  test("被移除的两个工具在 plugin.json 与 server.cjs 里都不存在", () => {
    const declared = declaredInPluginJson();
    for (const gone of ["dbx_remove_source", "dbx_get_schema_context"]) {
      assert.ok(!declared.includes(gone), `plugin.json 仍在声明 ${gone}`);
      assert.ok(!srv.AI_TOOLS.includes(gone), `server.cjs 的 AI_TOOLS 仍含 ${gone}`);
      assert.equal(srv.TOOLS[gone], undefined, `server.cjs 的 TOOLS 仍实现了 ${gone}`);
    }
  });

  // AI_TOOLS 声明的每一项都必须真的能用：少写一个 /__mcp 会返回 unknown，
  // 多写一个则是幽灵工具。既查「有实现」又查「/__mcp 真的认」。
  test("AI_TOOLS 的每一项 server.cjs 都有实现，且都是 TOOLS 的键", () => {
    for (const name of srv.AI_TOOLS) {
      assert.equal(typeof srv.TOOLS[name], "function", `${name} 在 AI_TOOLS 里但没有实现`);
    }
  });

  test("最终工具数为 10，新工具都在、批量写带了 useTransaction", () => {
    const declared = declaredInPluginJson();
    assert.equal(declared.length, 10, `工具数应为 10，实得 ${declared.length}: ${declared.join(",")}`);
    assert.equal(srv.AI_TOOLS.length, 10, `server.cjs AI_TOOLS 也应为 10，实得 ${srv.AI_TOOLS.length}`);
    for (const want of ["dbx_schema_diff", "dbx_schema_sync", "dbx_redis_command"]) {
      assert.ok(declared.includes(want), `plugin.json 缺少 ${want}`);
    }
    // redis 工具的描述必须写清「db 选逻辑库 / 不发 SELECT / 遍历用 SCAN」这三件
    const pjRedis = JSON.parse(fs.readFileSync(path.join(__dirname, "plugin.json"), "utf8"));
    const redis = pjRedis.contributes.mcpTools.find((t) => t.name === "dbx_redis_command");
    assert.ok(redis?.inputSchema?.properties?.db, "dbx_redis_command 的 schema 应声明 db");
    assert.deepEqual([...redis.inputSchema.required].sort(), ["command", "connectionId"].sort());
    assert.match(redis.description, /SELECT/, "描述要提示不要发 SELECT");
    assert.match(redis.description, /SCAN/, "描述要提示遍历用 SCAN");
    const pj = JSON.parse(fs.readFileSync(path.join(__dirname, "plugin.json"), "utf8"));
    const batch = pj.contributes.mcpTools.find((t) => t.name === "dbx_query_batch");
    assert.ok(batch?.inputSchema?.properties?.useTransaction, "dbx_query_batch 的 schema 应声明 useTransaction");
    const sync = pj.contributes.mcpTools.find((t) => t.name === "dbx_schema_sync");
    assert.match(sync.description, /不可回滚/, "dbx_schema_sync 描述必须写明 DDL 不可回滚");
    assert.match(sync.description, /dryRun/, "dbx_schema_sync 描述必须说明 dryRun");
  });
});
