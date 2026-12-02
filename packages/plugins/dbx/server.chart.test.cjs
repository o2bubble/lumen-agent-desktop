// ── /api/result-data 契约测试（图表的数据源）────────────────────────
//
// 这个端点只有三件事要钉死：
//   1. 返回**全量**行（不是第一页）—— 拿一页画图会把「第 1 页」冒充全量
//   2. 与 /api/result-page 应用**同一套**排序过滤 —— 表格显示什么图就画什么
//   3. 缓存过期 / 非法参数要明确报错，不能静默给空数组
//
// 另外校验响应字段名 —— UI 的 `chartStore` 按这组名字读（跨层契约，
// 改名不会报错，只会让图静默空白）。
//
// 运行: cd packages/plugins/dbx && node --test server.chart.test.cjs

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

// 60 行，足够跨过分页下限（20）并让排序/过滤看得出效果
function makeChartFixture() {
  return makeDbFile("chart", (db) => {
    db.exec(`CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT, amount REAL, qty INTEGER)`);
    const ins = db.prepare("INSERT INTO t(id,name,amount,qty) VALUES (?,?,?,?)");
    for (let i = 1; i <= 60; i++) {
      ins.run(i, `n${String(i).padStart(2, "0")}`, i * 1.5, i % 3 === 0 ? null : i);
    }
  });
}

const UI_FIELDS = ["cacheId", "columns", "rows", "totalRows", "unfilteredRows", "truncated"];

describe("/api/result-data", () => {
  let server;
  let fixture;
  let connectionId;
  let cacheId;

  before(async () => {
    fixture = makeChartFixture();
    server = await startServer(fixture.dir);
    connectionId = await addSqliteSource(server.port, "chart-fixture", fixture.dbPath);
    const q = await request(server.port, "POST", "/api/query", {
      connectionId,
      sql: "SELECT * FROM t ORDER BY id",
      pageSize: 20,
    });
    assert.equal(q.ok, true, q.error);
    cacheId = q.result.cacheId;
  });

  after(() => {
    server?.child.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch {}
  });

  async function getData(qs) {
    return request(server.port, "GET", `/api/result-data?${qs}`);
  }

  test("返回全量 60 行（不是第一页的 20 行），字段名与 UI 契约一致", async () => {
    const r = await getData(`cacheId=${cacheId}`);
    assert.equal(r.ok, true, r.error);
    const d = r.result;
    // UI 按这组名字读 —— 少一个就静默 undefined
    for (const f of UI_FIELDS) assert.ok(f in d, `响应缺少字段 ${f}（UI 的 chartStore 靠它）`);
    assert.equal(d.rows.length, 60, "必须是全量，而不是 pageSize=20 的第一页");
    assert.equal(d.totalRows, 60);
    assert.equal(d.unfilteredRows, 60);
    assert.equal(d.truncated, false);
    assert.deepEqual(d.columns.map((c) => c.name), ["id", "name", "amount", "qty"]);
    assert.ok(Array.isArray(d.rows[0]), "行是值数组，不是对象");
  });

  test("过滤：与表格同一套 applyQueryView（这里筛 qty 非空 → 40 行）", async () => {
    const filters = JSON.stringify([{ column: "qty", op: "isNotNull" }]);
    const r = await getData(`cacheId=${cacheId}&filters=${encodeURIComponent(filters)}`);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.totalRows, 40);
    assert.ok(r.result.rows.every((row) => row[3] !== null));
    assert.equal(r.result.unfilteredRows, 60, "过滤前总数仍要如实给出");
  });

  test("排序：desc 后首行是 id=60（图表的行顺序要跟着表格走）", async () => {
    const sort = JSON.stringify([{ column: "id", dir: "desc" }]);
    const r = await getData(`cacheId=${cacheId}&sort=${encodeURIComponent(sort)}`);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.rows[0][0], 60);
    assert.equal(r.result.rows[59][0], 1);
  });

  test("缓存过期 → ok:false + 可读原因（不返回空数组糊弄）", async () => {
    const r = await getData("cacheId=r-does-not-exist");
    assert.equal(r.ok, false);
    assert.match(r.error, /结果已过期/);
  });

  test("缺 cacheId / 非法 sort JSON → 明确报错", async () => {
    const missing = await getData("");
    assert.equal(missing.ok, false);
    assert.match(missing.error, /cacheId/);

    const bad = await getData(`cacheId=${cacheId}&sort=${encodeURIComponent("{not json")}`);
    assert.equal(bad.ok, false);
    assert.match(bad.error, /合法 JSON/);
  });

  test("/api/result-page 与 /api/result-data 都必须带 kind:\"table\"", async () => {
    // 2026-11-30 真 bug：pageView 原来不返回 kind，只有 /api/query 那条链
    // （dbx_query_panel）才有。排序/翻页一次之后 result.kind 就变 undefined，
    // 表格靠 `kind !== "message"` 兜住了，图表按 `kind === "table"` 判断 →
    // 直接显示「执行一条有结果集的查询后…」。
    // 两个端点返回的是同一个概念（一页表格结果），字段形状必须一致。
    const page = await request(server.port, "GET", `/api/result-page?cacheId=${cacheId}&page=0&pageSize=50`);
    assert.equal(page.ok, true, page.error);
    assert.equal(page.result.kind, "table", "/api/result-page 必须带 kind");

    const data = await getData(`cacheId=${cacheId}`);
    assert.equal(data.ok, true, data.error);
    // result-data 是「全量行」而不是分页视图，但消费方同样按 kind 分流
    assert.equal(data.result.kind, "table", "/api/result-data 必须带 kind");
  });

  test("未知列名过滤 → 报错，不静默忽略（否则图会画全量而用户以为筛过了）", async () => {
    const filters = JSON.stringify([{ column: "nope", op: "eq", value: 1 }]);
    const r = await getData(`cacheId=${cacheId}&filters=${encodeURIComponent(filters)}`);
    assert.equal(r.ok, false);
    assert.match(r.error, /nope/);
  });
});
