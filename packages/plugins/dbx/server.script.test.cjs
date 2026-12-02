// ── 多语句脚本的结构化结果（ticket 05，spec P2 / D1 / D1b / D1c）──
//
// 根因：`dbx_query_panel` 之前只读 `structuredContent.result`（单数），
// 多语句时引擎给的是 `results`（复数）→ 取到 undefined → 回退成 markdown 文本。
//
// 这一层只钉住「引擎返回的形状 → 面板拿到的形状」的映射，以及三条实测得来的
// 引擎行为（用真引擎 + 临时 SQLite，不 mock）：
//   · 遇错即停：第 2 条报错 → 只回前 2 条，且 stoppedAtIndex=1
//   · 判失败只能看 execution_error，不能看 error_message（成功语句也有值）
//   · 勾了开关走 execute_batch：单条报错时没有 structuredContent，要自己合成
//
// 运行: cd packages/plugins/dbx && node --test server.script.test.cjs

process.env.DBX_NO_LISTEN = "1";   // 必须在 require server.cjs 之前

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {
  makeDbFile,
  startServer,
  request,
  call,
  addSqliteSource,
} = require("./test-helpers.cjs");

// 两张表，足够写出「列名正确」与「表名写错会报错」两类脚本
function makeScriptFixture() {
  return makeDbFile("script", (db) => {
    db.exec(`CREATE TABLE a(id INTEGER PRIMARY KEY, name TEXT)`);
    db.exec(`CREATE TABLE b(k TEXT, v INTEGER)`);
    db.exec(`INSERT INTO a(id,name) VALUES (1,'x'),(2,'y')`);
    db.exec(`INSERT INTO b(k,v) VALUES ('p',10),('q',20)`);
  });
}

describe("多语句脚本 → kind:\"script\"", () => {
  let server;
  let fixture;
  let connectionId;

  before(async () => {
    fixture = makeScriptFixture();
    server = await startServer(fixture.dir);
    connectionId = await addSqliteSource(server.port, "script-fixture", fixture.dbPath);
  });

  after(() => {
    server?.child.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch {}
  });

  const run = (sql, extra = {}) =>
    request(server.port, "POST", "/api/query", { connectionId, sql, ...extra });

  test("两条 SELECT → kind:\"script\"，两条 kind:\"table\"，列名正确", async () => {
    const r = await run("SELECT * FROM a; SELECT * FROM b", { pageSize: 20 });
    assert.equal(r.ok, true, r.error);
    const res = r.result;
    assert.equal(res.kind, "script");
    assert.equal(res.statements.length, 2);
    for (const s of res.statements) {
      assert.equal(s.kind, "table", `第 ${s.index} 条应是 table：${JSON.stringify(s)}`);
    }
    assert.equal(res.statements[0].index, 0);
    assert.equal(res.statements[1].index, 1);
    assert.deepEqual(res.statements[0].columns.map((c) => c.name), ["id", "name"]);
    assert.deepEqual(res.statements[1].columns.map((c) => c.name), ["k", "v"]);
    assert.deepEqual(res.statements[0].rows, [[1, "x"], [2, "y"]]);
    assert.equal(res.rowCapPerStatement, 100);
    assert.equal(typeof res.elapsedMs, "number");
    assert.equal("stoppedAtIndex" in res, false, "全部成功时不应有 stoppedAtIndex");
  });

  test("三条中间报错 → 只回 2 条，第 2 条 error，stoppedAtIndex === 1", async () => {
    const r = await run("SELECT * FROM a; SELECT * FROM no_such; SELECT * FROM b");
    assert.equal(r.ok, true, r.error);
    const res = r.result;
    assert.equal(res.kind, "script");
    assert.equal(res.statements.length, 2, "引擎遇错即停，后面那条不执行");
    assert.equal(res.statements[1].kind, "error");
    assert.ok(res.statements[1].error && /no_such/.test(res.statements[1].error.message),
      `错误消息应提到表名：${JSON.stringify(res.statements[1])}`);
    // 多语句里的失败条也要带错误码（与 batch 单条归一那条一致）。
    // 2026-11-30 真机验收抓到过：只补了归一分支、漏了这里，面板错误块的码是空的。
    //
    // 这里只断言「字段存在且是字符串」：SQLite 的错误文本是 `no such table: x`，
    // 没有 MySQL 那种 `ERROR 1146 (42S02)` 数字码，提取不到时给 UNKNOWN_ERROR 是对的。
    assert.equal(typeof res.statements[1].error.code, "string",
      `错误码字段不能缺：${JSON.stringify(res.statements[1].error)}`);
    assert.ok(res.statements[1].error.code.length > 0);
    assert.equal(res.stoppedAtIndex, 1);
  });

  test("三条全成功 → 三条都不是 error（回归 error_message 陷阱）", async () => {
    const r = await run("SELECT 1; SELECT 2; SELECT 3");
    assert.equal(r.ok, true, r.error);
    const res = r.result;
    assert.equal(res.statements.length, 3);
    for (const s of res.statements) {
      assert.notEqual(s.kind, "error",
        `第 ${s.index} 条成功了却被标成 error，说明用了 error_message 判失败：${JSON.stringify(s)}`);
    }
    assert.equal("stoppedAtIndex" in res, false);
  });

  test("continueOnError: true 三条中间错 → 3 条全回，第 2 条 error，第 3 条正常", async () => {
    const r = await run("SELECT * FROM a; SELECT * FROM no_such; SELECT * FROM b", {
      continueOnError: true,
    });
    assert.equal(r.ok, true, r.error);
    const res = r.result;
    assert.equal(res.kind, "script");
    assert.equal(res.statements.length, 3, "continue_on_error 应跑完后两条");
    assert.equal(res.statements[1].kind, "error");
    assert.equal(res.statements[2].kind, "table");
    assert.deepEqual(res.statements[2].columns.map((c) => c.name), ["k", "v"]);
    assert.equal("stoppedAtIndex" in res, false, "继续执行完不算在中间停止");
  });

  test("useTransaction: true + 单条报错 → 仍返回一条 kind:\"error\"（归一逻辑）", async () => {
    const r = await run("SELECT * FROM no_such", { useTransaction: true });
    assert.equal(r.ok, true, `面板不该拿到 ok:false（归一后再返回）：${JSON.stringify(r)}`);
    const res = r.result;
    assert.equal(res.kind, "script");
    assert.equal(res.statements.length, 1, "单条报错也要合成一条，不能空白");
    assert.equal(res.statements[0].index, 0);
    assert.equal(res.statements[0].kind, "error");
    assert.ok(/no_such/.test(res.statements[0].error.message),
      `应带引擎的错误文本：${JSON.stringify(res.statements[0])}`);
    // 错误码要从引擎文本里提出来，不能留空 —— 面板的错误块要显示它，
    // 空着用户就没法拿错误码去搜
    assert.equal(typeof res.statements[0].error.code, "string");
    assert.notEqual(res.statements[0].error.code, "UNKNOWN_ERROR",
      `引擎文本里带了 ERROR 号，应能提取：${JSON.stringify(res.statements[0].error)}`);
  });

  test("单条 SELECT 回归 → 返回形状与改前一致（cacheId / pageSize / truncated / rowCap）", async () => {
    const r = await run("SELECT * FROM a", { pageSize: 20 });
    assert.equal(r.ok, true, r.error);
    const res = r.result;
    assert.equal(res.kind, "table", "单条语句一个字都不改");
    assert.equal(typeof res.cacheId, "string");
    assert.equal(res.pageSize, 20);
    assert.equal(res.truncated, false);
    assert.equal(res.rowCap, 9000);
    assert.deepEqual(res.columns.map((c) => c.name), ["id", "name"]);
    assert.equal(res.totalRows, 2);
  });

  test("单条 DDL → 仍走 kind:\"message\"", async () => {
    const r = await run("CREATE TABLE dd(a INT)");
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.kind, "message", JSON.stringify(r.result));
  });
});
