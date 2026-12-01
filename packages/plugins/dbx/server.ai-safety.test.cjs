// ── server.cjs 的 AI 安全闸门契约测试（ticket 02）──
//
// 跑真实 server.cjs + 真实引擎 + 临时 SQLite 库，只经 HTTP 断言：
//
//   · 闸门在 /__mcp 分发处：同意时执行、拒绝/超时/无人审批时表仍在
//   · 策略文件：PUT 校验、非法值 400 不落盘、GET 回读
//   · 只读语句不受闸门干预
//
// 运行: cd packages/plugins/dbx && node --test --test-concurrency=1 server.ai-safety.test.cjs
//
// ⚠️ `DBX_DATA_DIR` 指到临时目录（用 mktemp -d 或本文件自建），
// 否则会写进仓库里的 `.data/`，把开发者的真实连接配置搅进测试。

// 本文件的纯函数用例在**进程内** require server.cjs；必须在此之前设 DBX_NO_LISTEN，
// 否则 server.cjs 会自己监听端口、不导出测试入口（见 server.cjs 末尾）。
// HTTP 用例走 startServer() 子进程，显式清掉了这个变量，不受影响。
process.env.DBX_NO_LISTEN = "1";

const { test, describe, before, after, beforeEach } = require("node:test");
const srv = require("./server.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  makeDbFile,
  startServer,
  request,
  mcp,
  addSqliteSource,
} = require("./test-helpers.cjs");

/** 直接读库的当前内容 —— 断言「表还在不在」只看库里真实的数据。 */
function tableExists(dbPath, name) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name) != null;
  } finally {
    db.close();
  }
}

/** 轮询审批列表，直到出现一条 pending（或超时抛错）。 */
async function waitPending(port, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const r = await request(port, "GET", "/api/ai-approvals");
    assert.equal(r.ok, true, r.error);
    if (Array.isArray(r.items) && r.items.length > 0) return r.items[0];
    if (Date.now() > deadline) throw new Error("等待审批项超时");
    await new Promise((r2) => setTimeout(r2, 50));
  }
}

/**
 * 把某连接的若干档位设成指定 action（一次写多档，走 PUT /api/ai-safety）。
 *
 * **保留该连接已有的其它覆盖**：GET 回来的 `policy` 是合并后的有效值，
 * 旧版 setTier 每次只把单个档位写进去，连调两次后一次会冲掉前一次 ——
 * 测试夹具自己的缺陷，会让「两档一起设」的用例悄悄测错前提。
 */
async function setTiers(port, connectionId, patch) {
  const cur = await request(port, "GET", "/api/ai-safety");
  assert.equal(cur.ok, true, cur.error);
  const policy = { version: 1, default: { ...cur.default }, connections: {} };
  for (const c of cur.connections) {
    if (c.id === connectionId) policy.connections[c.id] = { ...c.policy, ...patch };
  }
  const put = await request(port, "PUT", "/api/ai-safety", policy);
  assert.equal(put.ok, true, put.error);
}

describe("server.cjs AI 安全闸门（ticket 02）", { concurrency: 1 }, () => {
  let server;
  let fixture;
  let connectionId;
  let dataDir;

  before(async () => {
    fixture = makeDbFile("aisafety", (db) => {
      db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT)");
      db.prepare("INSERT INTO t(id,name) VALUES (?,?)").run(1, "one");
    });
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbx-aisafety-data-"));
    server = await startServer(dataDir);
    connectionId = await addSqliteSource(server.port, "fixture", fixture.dbPath);
  });

  after(() => {
    server?.child.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  });

  // 每个用例从「t 表存在」出发 —— 允许/总是允许的用例会真的把表删掉，
  // 不重建的话后续用例会测在错误的前提上（真实的表状态，不是假设）。
  beforeEach(() => {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(fixture.dbPath);
    try {
      db.exec("DROP TABLE IF EXISTS t2");
      db.exec("DROP TABLE IF EXISTS t");
      db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT)");
      db.prepare("INSERT INTO t(id,name) VALUES (?,?)").run(1, "one");
    } finally {
      db.close();
    }
  });

  test("危险语句默认 ask → 挂起；允许一次后执行，表被删", async () => {
    await setTiers(server.port, connectionId, { danger: "ask" });
    // 先轮询一次，满足「面板在线」
    await request(server.port, "GET", "/api/ai-approvals");

    const pendingCall = mcp(server.port, "dbx_query", {
      connectionId,
      sql: "DROP TABLE t",
    });
    const item = await waitPending(server.port);
    assert.match(item.detail, /DROP TABLE t/);

    // 请求应当还在挂起：表依然存在
    assert.equal(tableExists(fixture.dbPath, "t"), true, "审批前表不应被删");

    const resolved = await request(server.port, "POST", `/api/ai-approvals/${item.id}`, {
      action: "allow_once",
    });
    assert.equal(resolved.ok, true, resolved.error);

    const r = await pendingCall;
    assert.equal(r.ok, true, r.error);
    assert.equal(tableExists(fixture.dbPath, "t"), false, "允许后表应被删");
  });

  test("拒绝 → 工具返回 AI_APPROVAL_DENIED，表仍在", async () => {
    await setTiers(server.port, connectionId, { danger: "ask" });
    await request(server.port, "GET", "/api/ai-approvals");

    const pendingCall = mcp(server.port, "dbx_query", { connectionId, sql: "DROP TABLE t" });
    const item = await waitPending(server.port);
    const resolved = await request(server.port, "POST", `/api/ai-approvals/${item.id}`, { action: "deny" });
    assert.equal(resolved.ok, true, resolved.error);

    const r = await pendingCall;
    assert.equal(r.ok, false, "拒绝后不应执行");
    assert.match(r.error, /AI_APPROVAL_DENIED/);
    assert.match(r.error, /拒绝/);
    assert.equal(tableExists(fixture.dbPath, "t"), true, "拒绝后表必须仍在");
  });

  test("策略 allow → 不挂起，直接执行", async () => {
    await setTiers(server.port, connectionId, { danger: "allow" });
    // 故意不轮询：allow 不该依赖面板是否在线
    const r = await mcp(server.port, "dbx_query", { connectionId, sql: "DROP TABLE t" });
    assert.equal(r.ok, true, r.error);
    assert.equal(tableExists(fixture.dbPath, "t"), false, "allow 策略下应直接执行");
  });

  test("策略 deny → 立即 AI_APPROVAL_DENIED，不入队", async () => {
    await setTiers(server.port, connectionId, { danger: "deny" });
    await request(server.port, "GET", "/api/ai-approvals");

    const r = await mcp(server.port, "dbx_query", { connectionId, sql: "DROP TABLE t" });
    assert.equal(r.ok, false);
    assert.match(r.error, /AI_APPROVAL_DENIED/);
    assert.match(r.error, /拒绝/);
    const list = await request(server.port, "GET", "/api/ai-approvals");
    assert.equal(list.items.length, 0, "deny 策略不应入队");
    assert.equal(tableExists(fixture.dbPath, "t"), true, "表必须仍在");
  });

  test("无审批者（从未轮询）→ 立即 AI_APPROVAL_UNAVAILABLE，表仍在", async () => {
    await setTiers(server.port, connectionId, { danger: "ask" });
    // 不轮询 /api/ai-approvals：面板等价于没打开。用全新的 server 保证「从未轮询过」，
    // 因为「最近 10s」窗口靠进程内时间戳，前面的用例轮询过就无法回到未轮询状态。
    const freshData = fs.mkdtempSync(path.join(os.tmpdir(), "dbx-aisafety-nopoll-"));
    const fresh = await startServer(freshData);
    try {
      const connId = await addSqliteSource(fresh.port, "fresh", fixture.dbPath);
      await setTiers(fresh.port, connId, { danger: "ask" });
      const started = Date.now();
      const r = await mcp(fresh.port, "dbx_query", { connectionId: connId, sql: "DROP TABLE t" });
      assert.equal(r.ok, false);
      assert.match(r.error, /AI_APPROVAL_UNAVAILABLE/);
      assert.ok(Date.now() - started < 5000, "无审批者时应立即失败，不挂 45 秒");
      assert.equal(tableExists(fixture.dbPath, "t"), true, "表必须仍在");
    } finally {
      fresh.child.kill();
      try { fs.rmSync(freshData, { recursive: true, force: true }); } catch {}
    }
  });

  test("PUT 非法 action → 400，文件内容不变；合法写入后 GET 读回", async () => {
    const policyFile = path.join(dataDir, "ai-safety.json");
    const before = fs.readFileSync(policyFile, "utf8");
    const bad = await request(server.port, "PUT", "/api/ai-safety", {
      version: 1,
      default: { read: "allow", write: "allow", danger: "explode" },
      connections: {},
    });
    assert.equal(bad.ok, false, "非法 action 应被拒");
    assert.equal(fs.readFileSync(policyFile, "utf8"), before, "非法写入不应落盘");

    const good = await request(server.port, "PUT", "/api/ai-safety", {
      version: 1,
      default: { read: "allow", write: "allow", danger: "allow" },
      connections: {},
    });
    assert.equal(good.ok, true, good.error);
    const got = await request(server.port, "GET", "/api/ai-safety");
    assert.equal(got.ok, true, got.error);
    assert.equal(got.default.danger, "allow", "合法写入应能读回");
  });

  test("只读 SELECT 不受闸门干预（danger=deny 也照常返回）", async () => {
    await setTiers(server.port, connectionId, { danger: "deny" });
    const r = await mcp(server.port, "dbx_query", { connectionId, sql: "SELECT 1 AS one" });
    assert.equal(r.ok, true, r.error);
  });

  // write 档的「总是允许」只能写 write —— 曾经端点按 danger 兜底，
  // 用户批准了一条 UPDATE(WHERE)，却把 DROP/FLUSHALL 所在的那档也放开了。
  test("write 档的总是允许 → 只写 write=allow，danger 保持 ask", async () => {
    // 两档要一起写：一次调用设两档，且保留该连接已有的其它覆盖
    await setTiers(server.port, connectionId, { write: "ask", danger: "ask" });
    await request(server.port, "GET", "/api/ai-approvals");

    const pendingCall = mcp(server.port, "dbx_query", {
      connectionId,
      sql: "UPDATE t SET name='x' WHERE id=1",
    });
    const item = await waitPending(server.port);
    assert.equal(item.tier, "write", "审批项应记录 write 档");
    const resolved = await request(server.port, "POST", `/api/ai-approvals/${item.id}`, { action: "allow_always" });
    assert.equal(resolved.ok, true, resolved.error);
    const r = await pendingCall;
    assert.equal(r.ok, true, r.error);

    const policy = JSON.parse(fs.readFileSync(path.join(dataDir, "ai-safety.json"), "utf8"));
    assert.equal(policy.connections[connectionId]?.write, "allow", "总是允许应写 write=allow");
    assert.equal(policy.connections[connectionId]?.danger, "ask", "不相关的 danger 档不能被顺带放开");
  });

  // 批量的审批项必须让人看到**整段**要执行的东西，而不是只有危险那条：
  // 用户批准的是「整段脚本」，只显示 DROP 那一条会让人以为其余几条不会跑。
  test("批量整段审批：dbx_query_batch 含 DROP → 挂起，detail 含整段两条；拒绝后表仍在", async () => {
    await setTiers(server.port, connectionId, { danger: "ask" });
    await request(server.port, "GET", "/api/ai-approvals");

    const pendingCall = mcp(server.port, "dbx_query_batch", {
      connectionId,
      statements: ["SELECT 1", "DROP TABLE t"],
    });
    const item = await waitPending(server.port);
    assert.equal(item.tier, "danger");
    assert.match(item.detail, /SELECT 1/, "detail 应包含整段的第一条（非危险）语句");
    assert.match(item.detail, /DROP TABLE t/, "detail 应包含危险语句");

    assert.equal(tableExists(fixture.dbPath, "t"), true, "审批前表不应被删");
    const resolved = await request(server.port, "POST", `/api/ai-approvals/${item.id}`, { action: "deny" });
    assert.equal(resolved.ok, true, resolved.error);

    const r = await pendingCall;
    assert.equal(r.ok, false, "拒绝后不应执行");
    assert.match(r.error, /AI_APPROVAL_DENIED/);
    assert.equal(tableExists(fixture.dbPath, "t"), true, "拒绝后表必须仍在");
  });

  // spec US20：AI 对 Redis 连接用 dbx_query 时，错误里必须告诉它改用
  // dbx_execute_redis_command。这里用真实引擎 + 指向本机空端口的假 redis 连接
  // （不连得上也无所谓）：闸门判定发生在引擎之前，报「打不了」的是引擎。
  test("SQL 打在 Redis 连接上 → 错误提示改用 dbx_execute_redis_command", async () => {
    const add = await mcp(server.port, "dbx_add_source", {
      name: "fake-redis",
      dbType: "redis",
      // 留空格保证「一定连不上」—— 若测试机恰好有 redis 监听 16379 也不会真执行命令
      host: "127.0.0.1 ",
      port: 16379,
    });
    assert.equal(add.ok, true, add.error);
    const m = /id:\s*([0-9a-f-]{36})/.exec(add.text || "");
    assert.ok(m, `连接回执里没有 id：${add.text}`);
    const redisId = m[1];

    const r = await mcp(server.port, "dbx_query", { connectionId: redisId, sql: "GET k" });
    assert.equal(r.ok, false, "SQL 打 Redis 连接应当报错");
    // 如实断言：错误来自引擎，且包含「改用 dbx_execute_redis_command」的提示
    assert.match(r.error, /dbx_execute_redis_command/, "错误里应告诉 AI 改用 Redis 工具");
  });

  test("总是允许（allow_always）→ 落盘该连接 danger=allow，下一次直接执行", async () => {
    await setTiers(server.port, connectionId, { danger: "ask" });
    await request(server.port, "GET", "/api/ai-approvals");

    const pendingCall = mcp(server.port, "dbx_query", { connectionId, sql: "DROP TABLE t" });
    const item = await waitPending(server.port);
    const resolved = await request(server.port, "POST", `/api/ai-approvals/${item.id}`, { action: "allow_always" });
    assert.equal(resolved.ok, true, resolved.error);
    const r = await pendingCall;
    assert.equal(r.ok, true, r.error);
    assert.equal(tableExists(fixture.dbPath, "t"), false, "总是允许后应执行");

    const policy = JSON.parse(fs.readFileSync(path.join(dataDir, "ai-safety.json"), "utf8"));
    assert.equal(policy.connections[connectionId]?.danger, "allow", "总是允许应按连接写 danger=allow");

    // 第二次危险操作不再需要审批
    const second = await mcp(server.port, "dbx_query", { connectionId, sql: "CREATE TABLE t2(id INTEGER)" });
    assert.equal(second.ok, true, second.error);
  });
});

// ── dbx_redis_command 的参数编排（ticket 03）──
//
// 本票不要求真 Redis：把「连接解析」和「转发」都做成可注入的纯函数，
// 与 resolveSyncDeps 同一种风格。这里直接对着纯函数断言，不需要引擎、不需要网络。
// 闸门侧另有一条用例证明它走的是 classifyRedisCommand（见文件末尾）。
describe("buildRedisToolCall（票 03）", { concurrency: 1 }, () => {
  const redisConn = { id: "r1", name: "cache", type: "redis" };
  const pgConn = { id: "p1", name: "prod", type: "postgres" };

  test("命令必填：缺失 / 空串都报错", () => {
    for (const args of [{}, { command: "" }, { command: "   " }, null]) {
      assert.throws(
        () => srv.buildRedisToolCall(args, redisConn),
        /command/,
        `args=${JSON.stringify(args)} 应因 command 缺失报错`,
      );
    }
  });

  test("非 redis 连接：报错并带出实际类型", () => {
    assert.throws(
      () => srv.buildRedisToolCall({ command: "PING" }, pgConn),
      /postgres/,
      "错误里应说明该连接实际是 postgres",
    );
  });

  test("redis 连接：转发 dbx_execute_redis_command，connection_id 用解析后的 id", () => {
    const call = srv.buildRedisToolCall({ command: "GET k" }, redisConn);
    assert.equal(call.name, "dbx_execute_redis_command");
    assert.deepEqual(call.args, { connection_id: "r1", command: "GET k" });
  });

  test("db 透传；不传 db 时 args 里**没有** db 键（不塞 undefined）", () => {
    const withDb = srv.buildRedisToolCall({ command: "SCAN 0", db: 2 }, redisConn);
    assert.equal(withDb.args.db, 2);
    const noDb = srv.buildRedisToolCall({ command: "PING" }, redisConn);
    assert.equal("db" in noDb.args, false);
  });

  test("connectionId 未解析出来（conn 为 null）→ 报找不到连接，不转发", () => {
    assert.throws(() => srv.buildRedisToolCall({ command: "PING" }, null), /找不到连接|连接/);
  });
});

// ── 闸门分流：redis 用 classifyRedisCommand，不要落回 classifySql ──
//
// 关键点：`FLUSHALL` 用 classifySql 判是 write（首词不在 SQL 危险名单），
// 用 classifyRedisCommand 判才是 danger。默认策略 danger=ask、write=allow，
// 所以「危险命令必须先挂起」这条只有在分对判定器时才成立。
describe("dbx_redis_command 的闸门判定（票 03）", { concurrency: 1 }, () => {
  const redisConn = { id: "r1", name: "c", type: "redis" };

  test("FLUSHALL 判 danger；GET 判 write", () => {
    assert.equal(srv.guardTierOf("dbx_redis_command", ["FLUSHALL"]), "danger");
    assert.equal(srv.guardTierOf("dbx_redis_command", ["GET k"]), "write");
    // 对照：同一串 SQL 判定器判出来是 write —— 证明分流真的换了判定器
    assert.equal(srv.guardTierOf("dbx_query", ["FLUSHALL"]), "write");
  });
});
