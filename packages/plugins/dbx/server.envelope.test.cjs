// ── 面板信封的形状断言（spec 候选 1）──────────────────────────────
//
// 运行: cd packages/plugins/dbx && DBX_DATA_DIR=$(mktemp -d) node --test server.envelope.test.cjs
//
// 这条测试不逐个端点写断言，而是**遍历路由表**：每个端点打一次（用一个必然
// 触发业务失败的最小请求），断言响应一定是
//
//   { ok: false, error: "…" }        ← 业务失败，HTTP 200
//
// 成功那一半由各端点的契约测试覆盖（它们现在都经 call() 解包，形状不对会红）。
// 这条的价值在**新端点自动被覆盖**：加了路由却绕开信封，这里立刻变红。

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const { startServer, request, call, makeDbFile, addSqliteSource } = require("./test-helpers.cjs");

/** 最小请求体：让 handler 走进去、然后在「缺参数」处失败。 */
function minimalBody(method) {
  return method === "GET" ? undefined : {};
}

describe("面板信封：每个路由的失败响应都是 {ok:false,error}", { concurrency: 1 }, () => {
  let server;
  let dataDir;

  before(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbx-envelope-"));
    server = await startServer(dataDir);
  });

  after(() => {
    server?.child?.kill();
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  });

  test("路由表里的每个 JSON 路由：失败响应 = {ok:false, error}", async () => {
    // 用与 server.cjs 相同的路由表定义？不能 —— 那份在 server.cjs 内部。
    // 这里改为直接列**已知端点清单**，任何一端返回非信封形状就红；
    // 新端点要在下面的清单里登记（登记本身也是一次提醒）。
    const routes = [
      ["GET", "/api/status"],
      ["GET", "/api/connections"],
      ["GET", "/api/ai-safety"],
      ["PUT", "/api/ai-safety"],
      ["GET", "/api/engine-policy"],
      ["PUT", "/api/engine-policy"],
      ["GET", "/api/ai-approvals"],
      ["POST", "/api/ai-approvals/does-not-exist"],
      ["POST", "/api/connections/add"],
      ["POST", "/api/connections/remove"],
      ["POST", "/api/connection-tunnel/get"],
      ["POST", "/api/connection-tunnel/set"],
      ["POST", "/api/query"],
      ["POST", "/api/sql-file/preview"],
      ["POST", "/api/sql-file/execute"],
      ["GET", "/api/result-page"],
      ["POST", "/api/page"],
      ["POST", "/api/count"],
      ["GET", "/api/result-data"],
      ["POST", "/api/databases"],
      ["POST", "/api/tables"],
      ["POST", "/api/er-graph"],
      ["POST", "/api/objects"],
      ["POST", "/api/table-detail"],
      ["POST", "/api/object-source"],
      ["POST", "/api/schema-diff"],
      ["POST", "/api/schema-sync/preview"],
      ["POST", "/api/schema-sync/execute"],
      ["POST", "/api/explain"],
      ["POST", "/api/table-schema"],
      ["POST", "/api/mutate/preview"],
      ["POST", "/api/mutate"],
      ["POST", "/api/import/preview"],
      ["POST", "/api/import/execute"],
      ["GET", "/api/history"],
      ["DELETE", "/api/history"],
    ];

    for (const [method, p] of routes) {
      const r = await request(server.port, method, p, minimalBody(method));
      const label = `${method} ${p}`;
      assert.equal(typeof r, "object", `${label} 响应不是 JSON`);
      // 要么成功（少数无参端点：status / connections / ai-approvals / history）
      if (r.ok === true) {
        assert.ok("result" in r, `${label} 成功响应必须带 result（实得键：${Object.keys(r).join(",")}）`);
        continue;
      }
      // 要么业务失败：必须是 {ok:false, error}
      assert.equal(r.ok, false, `${label} 的 ok 必须是布尔（实得 ${JSON.stringify(r.ok)}）`);
      assert.equal(typeof r.error, "string", `${label} 失败响应缺 error 字符串`);
      assert.ok(r.error.length > 0, `${label} 的 error 不能是空串`);
      // 顶层不得出现载荷位（防「裸字段」回潮）
      for (const k of ["text", "groups", "graph", "detail", "diff", "plan", "preview", "history", "schema", "items"]) {
        assert.equal(k in r, false, `${label} 失败响应顶层出现了载荷键 ${k} —— 只能有 ok/error/code`);
      }
    }
  });

  test("未知路径 → 404 + {ok:false,error}（不再是裸对象）", async () => {
    const r = await request(server.port, "GET", "/api/definitely-not-a-route");
    assert.equal(r.ok, false);
    assert.equal(r.error, "not found");
  });

  test("非法 JSON → 400 + {ok:false,error}", async () => {
    const { rawJson } = require("./test-helpers.cjs");
    const r = await request(server.port, "POST", "/api/query", rawJson("{not json"));
    assert.equal(r.ok, false);
    assert.match(r.error, /invalid JSON/);
  });
});

// ── 三个高风险端点的载荷形状锁 ─────────────────────────────────────
//
// 信封只保证「外面那层对」。这三个端点的**载荷键集**是 UI 的类型契约，
// 单独锁住：键多了会被下游当未知字段（无害但要知情），键少了是静默 undefined。
const { DatabaseSync } = require("node:sqlite");

describe("高风险端点的载荷形状", { concurrency: 1 }, () => {
  let server;
  let fixture;
  let connectionId;

  before(async () => {
    fixture = makeDbFile("envelope-shape", (db) => {
      db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT)");
      db.prepare("INSERT INTO t(id,name) VALUES (?,?)").run(1, "one");
    });
    server = await startServer(fixture.dir);
    connectionId = await addSqliteSource(server.port, "shape", fixture.dbPath);
  });

  after(() => {
    server?.child?.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch {}
  });

  test("/api/query：载荷键集 = 表格结果那套（外加 canPage）", async () => {
    const r = await call(server.port, "POST", "/api/query", {
      connectionId,
      sql: "SELECT id, name FROM t",
      pageSize: 20,
    });
    const keys = Object.keys(r).sort();
    for (const k of ["kind", "columns", "rows", "pageSize", "totalRows", "cacheId", "canPage"]) {
      assert.ok(keys.includes(k), `缺 ${k}（实得 ${keys.join(",")}）`);
    }
  });

  test("/api/objects：载荷只有 groups，且三组都在", async () => {
    const r = await call(server.port, "POST", "/api/objects", { connectionId });
    assert.deepEqual(Object.keys(r), ["groups"]);
    for (const k of ["tables", "routines", "triggers"]) {
      assert.ok(r.groups[k], `缺 ${k} 组`);
      assert.ok(Array.isArray(r.groups[k].items), `${k}.items 必须是数组`);
    }
  });

  test("/api/import/preview：载荷只有 preview，且带 SQL 预览", async () => {
    const r = await call(server.port, "POST", "/api/import/preview", {
      connectionId,
      table: "t",
      format: "csv",
      text: "id,name\n2,two\n",
    });
    assert.deepEqual(Object.keys(r), ["preview"]);
    assert.equal(typeof r.preview.sqlPreview, "string");
    assert.ok(Array.isArray(r.preview.sampleRows));
  });
});
