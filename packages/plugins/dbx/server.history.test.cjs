// ── server.cjs 的查询历史契约测试（ticket 07）──
//
// 历史是**面板专用**：面板每次通过 /api/query 跑的 SQL 自动记录，AI 经 /__mcp
// 跑的查询不记录。落到 `<DBX_DATA_DIR>/query-history.json`，上限 500 条丢最旧，
// 文件损坏时读成空列表而不是崩。
//
// 运行: cd packages/plugins/dbx && node --test server.history.test.cjs

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  makeFixture,
  startServer,
  request,
  mcp,
  addSqliteSource,
} = require("./server.test-helpers.cjs");

const HISTORY_FILE = "query-history.json";

describe("server.cjs 查询历史契约（ticket 07）", () => {
  let server;
  let fixture;
  let connectionId;
  const dataDir = () => path.join(fixture.dir, ".data");
  const historyPath = () => path.join(dataDir(), HISTORY_FILE);

  before(async () => {
    fixture = makeFixture("history");
    server = await startServer(dataDir());
    connectionId = await addSqliteSource(server.port, "历史测试", fixture.dbPath);
  });

  after(() => {
    server?.child.kill();
    try {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    } catch {}
  });

  const listHistory = async () => {
    const r = await request(server.port, "GET", "/api/history");
    assert.equal(r.ok, true, r.error);
    return r.history;
  };
  const clearHistory = () => request(server.port, "DELETE", "/api/history");
  const runQuery = (sql) => request(server.port, "POST", "/api/query", { connectionId, sql, pageSize: 20 });

  test("查询后能在历史里看到它：SQL、连接、库、耗时、行数", async () => {
    await clearHistory();
    const q = await runQuery("SELECT * FROM t WHERE id <= 3");
    assert.equal(q.ok, true, q.error);

    const h = await listHistory();
    assert.equal(h.length, 1);
    const e = h[0];
    assert.equal(e.sql, "SELECT * FROM t WHERE id <= 3");
    assert.equal(e.connectionId, connectionId);
    assert.equal(e.connectionName, "历史测试");
    assert.equal(typeof e.elapsedMs, "number");
    assert.ok(e.elapsedMs >= 0);
    assert.equal(e.rowCount, 3, "行数应是返回的行数");
    assert.equal(e.ok, true);
    assert.ok(typeof e.at === "string" && !Number.isNaN(Date.parse(e.at)), `at 应是时间戳：${e.at}`);
  });

  test("最近的排在最前", async () => {
    await clearHistory();
    await runQuery("SELECT 1 AS a");
    await runQuery("SELECT 2 AS b");
    const h = await listHistory();
    assert.equal(h.length, 2);
    assert.equal(h[0].sql, "SELECT 2 AS b");
    assert.equal(h[1].sql, "SELECT 1 AS a");
  });

  test("失败的查询也记录，并带错误码与错误信息", async () => {
    await clearHistory();
    const bad = await runQuery("SELECT * FROM no_such_table");
    assert.equal(bad.ok, false, "查询本身应失败");

    const h = await listHistory();
    assert.equal(h.length, 1);
    assert.equal(h[0].ok, false);
    assert.ok(h[0].error && typeof h[0].error.code === "string" && h[0].error.code.length > 0,
      `应带错误码：${JSON.stringify(h[0].error)}`);
    assert.ok(h[0].error.message, "应带错误信息");
    assert.equal(h[0].rowCount, 0);
  });

  test("写入语句记录影响行数", async () => {
    await clearHistory();
    const q = await runQuery("UPDATE t SET n = n WHERE id <= 2");
    assert.equal(q.ok, true, q.error);
    const h = await listHistory();
    assert.equal(h.length, 1);
    assert.equal(h[0].rowCount, 2, "UPDATE 两行 → 影响行数 2");
  });

  test("AI 的查询不混入历史", async () => {
    await clearHistory();
    const ai = await mcp(server.port, "dbx_query", { connectionId, sql: "SELECT * FROM t" });
    assert.equal(ai.ok, true, ai.error);
    assert.deepEqual(await listHistory(), [], "面板历史里不应出现 AI 的查询");
  });

  test("清空后列表为空，且文件内容仍是合法 JSON", async () => {
    await runQuery("SELECT 1 AS a");
    assert.ok((await listHistory()).length > 0);

    const del = await clearHistory();
    assert.equal(del.ok, true, del.error);
    assert.deepEqual(await listHistory(), []);

    // 文件要么不存在、要么是合法 JSON 数组（不能半截）
    if (fs.existsSync(historyPath())) {
      const parsed = JSON.parse(fs.readFileSync(historyPath(), "utf8"));
      assert.ok(Array.isArray(parsed));
      assert.equal(parsed.length, 0);
    }
  });

  test("历史文件中不含密码等敏感字段", async () => {
    await clearHistory();
    await runQuery("SELECT 1 AS a");
    // 看磁盘上的文件原文，不只信返回体
    const text = fs.readFileSync(historyPath(), "utf8");
    for (const key of ["password", "secret", "DBX_SECRET_KEY", "token"]) {
      assert.ok(!text.includes(key), `历史文件里不应出现 ${key}`);
    }
    const h = await listHistory();
    assert.deepEqual(
      Object.keys(h[0]).sort(),
      ["at", "connectionId", "connectionName", "database", "elapsedMs", "error", "ok", "rowCount", "sql"],
      "字段白名单：只保留这些",
    );
  });

  test("连续查询多轮后条数稳定在 500（丢最旧）", async () => {
    await clearHistory();
    // 一次跑 505 条：每条 SQL 唯一，便于确认留下的是**最新**的 500 条
    for (let i = 0; i < 505; i++) {
      const r = await runQuery(`SELECT ${i} AS v`);
      assert.equal(r.ok, true, r.error);
    }
    const h = await listHistory();
    assert.equal(h.length, 500, "上限 500，条数应稳定在 500");
    assert.equal(h.at(-1).sql, "SELECT 5 AS v", "最旧的一条应是第 6 次查询（前 5 条被丢）");
    assert.equal(h[0].sql, "SELECT 504 AS v", "最新的排第一");
    const n = JSON.parse(fs.readFileSync(historyPath(), "utf8")).length;
    assert.equal(n, 500, "磁盘上的文件同样只保留 500 条");
  });
});

describe("server.cjs 查询历史：文件损坏（ticket 07）", () => {
  let server;
  let fixture;

  before(async () => {
    fixture = makeFixture("history-corrupt");
    // 先让插件把数据目录建起来，再塞一个坏文件 —— 模拟断电写了半截
    server = await startServer(path.join(fixture.dir, ".data"));
    server.child.kill();
    await new Promise((r) => server.child.once("exit", r));
    fs.mkdirSync(path.join(fixture.dir, ".data"), { recursive: true });
    fs.writeFileSync(path.join(fixture.dir, ".data", HISTORY_FILE), '{"sql":"半截", "rows":[', "utf8");
    server = await startServer(path.join(fixture.dir, ".data"));
  });

  after(() => {
    server?.child.kill();
    try {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    } catch {}
  });

  test("读到损坏文件不崩：返回空列表；之后仍能正常记录", async () => {
    const r = await request(server.port, "GET", "/api/history");
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.history, [], "损坏文件应读成空列表");

    const connectionId = await addSqliteSource(server.port, "recover", fixture.dbPath);
    const q = await request(server.port, "POST", "/api/query", {
      connectionId, sql: "SELECT 1 AS a", pageSize: 20,
    });
    assert.equal(q.ok, true, q.error);

    const again = await request(server.port, "GET", "/api/history");
    assert.equal(again.ok, true);
    assert.equal(again.history.length, 1, "损坏后被新写入覆盖，恢复为可读");
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(fixture.dir, ".data", HISTORY_FILE), "utf8")));
  });
});
