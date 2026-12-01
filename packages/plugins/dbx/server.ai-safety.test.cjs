// ── server.cjs 的 AI 安全闸门契约测试（ticket 02）──
//
// 跑真实 server.cjs + 真实引擎 + 临时 SQLite 库，只经 HTTP 断言：
//
//   · 闸门在 /__mcp 分发处：同意时执行、拒绝/超时/无人审批时表仍在
//   · 策略文件：PUT 校验、非法值 400 不落盘、GET 回读
//   · 只读语句不受闸门干预
//
// 运行: cd packages/plugins/dbx && node --test server.ai-safety.test.cjs
//
// ⚠️ `DBX_DATA_DIR` 指到临时目录（用 mktemp -d 或本文件自建），
// 否则会写进仓库里的 `.data/`，把开发者的真实连接配置搅进测试。

const { test, describe, before, after, beforeEach } = require("node:test");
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

/** 把某连接某档位设成 action（走 PUT /api/ai-safety）。 */
async function setTier(port, connectionId, tier, action) {
  const cur = await request(port, "GET", "/api/ai-safety");
  assert.equal(cur.ok, true, cur.error);
  const policy = { version: 1, default: { ...cur.default }, connections: {} };
  for (const c of cur.connections) {
    if (c.id === connectionId) policy.connections[c.id] = { [tier]: action };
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
    await setTier(server.port, connectionId, "danger", "ask");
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
    await setTier(server.port, connectionId, "danger", "ask");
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
    await setTier(server.port, connectionId, "danger", "allow");
    // 故意不轮询：allow 不该依赖面板是否在线
    const r = await mcp(server.port, "dbx_query", { connectionId, sql: "DROP TABLE t" });
    assert.equal(r.ok, true, r.error);
    assert.equal(tableExists(fixture.dbPath, "t"), false, "allow 策略下应直接执行");
  });

  test("策略 deny → 立即 AI_APPROVAL_DENIED，不入队", async () => {
    await setTier(server.port, connectionId, "danger", "deny");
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
    await setTier(server.port, connectionId, "danger", "ask");
    // 不轮询 /api/ai-approvals：面板等价于没打开。用全新的 server 保证「从未轮询过」，
    // 因为「最近 10s」窗口靠进程内时间戳，前面的用例轮询过就无法回到未轮询状态。
    const freshData = fs.mkdtempSync(path.join(os.tmpdir(), "dbx-aisafety-nopoll-"));
    const fresh = await startServer(freshData);
    try {
      const connId = await addSqliteSource(fresh.port, "fresh", fixture.dbPath);
      await setTier(fresh.port, connId, "danger", "ask");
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
    await setTier(server.port, connectionId, "danger", "deny");
    const r = await mcp(server.port, "dbx_query", { connectionId, sql: "SELECT 1 AS one" });
    assert.equal(r.ok, true, r.error);
  });

  // write 档的「总是允许」只能写 write —— 曾经端点按 danger 兜底，
  // 用户批准了一条 UPDATE(WHERE)，却把 DROP/FLUSHALL 所在的那档也放开了。
  test("write 档的总是允许 → 只写 write=allow，danger 保持 ask", async () => {
    // 两档要一起写：setTier 会整体替换该连接的覆盖表，分两次调用后一次会冲掉前一次
    const cur = await request(server.port, "GET", "/api/ai-safety");
    const put = await request(server.port, "PUT", "/api/ai-safety", {
      version: 1,
      default: { ...cur.default },
      connections: { [connectionId]: { write: "ask", danger: "ask" } },
    });
    assert.equal(put.ok, true, put.error);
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

  test("总是允许（allow_always）→ 落盘该连接 danger=allow，下一次直接执行", async () => {
    await setTier(server.port, connectionId, "danger", "ask");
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
