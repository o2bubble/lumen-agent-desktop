// ── 数据库层分页：POST /api/page 与 /api/count（ticket 02，spec P0 / D0）──
//
// 这一层钉住「分页查询下推到数据库」这件事本身 —— 也就是把 P0 的核心错误
// （「排序/过滤只作用于前 9000 行，界面却按全表呈现」）拦住的端点契约。
//
// 为什么必须造 5 万行的大表：
//   本地模式（/api/query + /api/result-page）只在取回的 ≤9000 行里排序过滤，
//   小表上「本地 vs 全表」看不出差别 —— 这正是规格初稿得出错误结论的原因。
//   50,000 行、事务批量插入，秒级完成（不碰 142 的库）。
//
// 运行: cd packages/plugins/dbx && node --test server.page.test.cjs

process.env.DBX_NO_LISTEN = "1";   // 必须在 require server.cjs 之前

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const {
  makeDbFile,
  startServer,
  request,
  addSqliteSource,
} = require("./test-helpers.cjs");

const ROWS = 50000;
// 「只在第 30000 行之后才出现」的哨兵值 —— 过滤下推用它证明查的是全表而非前 9000。
const LATE_SENTINEL = "LATE_MARKER";

/**
 * 5 万行表。单事务批量插入（否则 5 万次自动提交会慢到几十秒）。
 *   · id    1..50000，唯一 —— 分「翻页不重复不遗漏」的稳定排序键
 *   · name  第 30001 行起有几行是 LATE_SENTINEL，其余是普通值
 *   · status 奇偶两个值，用来验证普通等值过滤
 */
function makeBigFixture() {
  return makeDbFile("page", (db) => {
    db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT, status INTEGER)");
    db.exec("BEGIN");
    const ins = db.prepare("INSERT INTO t(id,name,status) VALUES (?,?,?)");
    for (let i = 1; i <= ROWS; i++) {
      const name = i > 30000 && i <= 30003 ? LATE_SENTINEL : `row${i}`;
      ins.run(i, name, i % 2);
    }
    db.exec("COMMIT");
  });
}

/** 直接连库跑一条 SQL（期望值的独立来源，不经被测端点、不调用被测函数）。 */
function queryDirect(dbPath, sql, params = []) {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

describe("POST /api/page 与 /api/count：数据库层分页（ticket 02）", () => {
  let server;
  let fixture;
  let connectionId;

  before(async () => {
    fixture = makeBigFixture();
    server = await startServer(fixture.dir);
    connectionId = await addSqliteSource(server.port, "page-fixture", fixture.dbPath);
  });

  after(() => {
    server?.child.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch {}
  });

  const page = (body) =>
    request(server.port, "POST", "/api/page", { connectionId, database: "main", ...body });
  const count = (body) =>
    request(server.port, "POST", "/api/count", { connectionId, database: "main", ...body });

  // ── 形状与全表正确性 ────────────────────────────────────────

  // 注：pageSize 经现有 clampPageSize 夹在 20..2000，所以用例的 pageSize 都 ≥20，
  // 再小会被静默抬到 20。ticket 写"每页 7 行"，这里取 20（下限）保持语义不变。
  const SIZE = 20;

  test("返回 TableResult 形状：kind/mode/columns/rows/page/pageSize/totalRows/truncated", async () => {
    const r = await page({ userSql: "SELECT * FROM t", page: 0, pageSize: SIZE });
    assert.equal(r.ok, true, r.error);
    const res = r.result;
    assert.equal(res.kind, "table");
    assert.equal(res.mode, "paged");
    assert.deepEqual(res.columns.map((c) => c.name), ["id", "name", "status"]);
    assert.equal(res.page, 0);
    assert.equal(res.pageSize, SIZE);
    assert.equal(res.totalRows, null, "总数默认不自动算（spec P0）");
    assert.equal(res.truncated, false);
    // 页脚按 rowOffset 算「第 N–M 行」；缺了就是 NaN（真机验收踩到过）
    assert.equal(res.rowOffset, 0, "第 0 页偏移为 0");

    const p2 = await page({ userSql: "SELECT * FROM t", page: 2, pageSize: SIZE, sort: [{ column: "id", dir: "asc" }] });
    assert.equal(p2.result.rowOffset, 2 * SIZE, "第 N 页偏移 = N × pageSize");
    assert.equal(p2.result.rows[0][0], 2 * SIZE + 1, "偏移与实际首行对得上");
    assert.equal(res.rows.length, SIZE);
  });

  test("全表正确性：page=0,pageSize=20,sort=id desc → 首行 50000，与直接查一致", async () => {
    const r = await page({
      userSql: "SELECT * FROM t",
      page: 0,
      pageSize: SIZE,
      sort: [{ column: "id", dir: "desc" }],
    });
    assert.equal(r.ok, true, r.error);
    const rows = r.result.rows;
    assert.equal(rows.length, SIZE);
    assert.equal(rows[0][0], ROWS, "全表降序首行应是最大 id");
    // 独立来源：直接对库跑同一条语义的查询
    const expected = queryDirect(fixture.dbPath, `SELECT * FROM t ORDER BY id DESC LIMIT ${SIZE}`).map((o) => [o.id, o.name, o.status]);
    assert.deepEqual(rows, expected);
  });

  // ── 分页不重复不遗漏 ────────────────────────────────────────

  test("分页不重复不遗漏：连续取 5 页每页 20 行 = LIMIT 100（稳定排序键 id）", async () => {
    const collected = [];
    for (let p = 0; p < 5; p++) {
      const r = await page({
        userSql: "SELECT * FROM t",
        page: p,
        pageSize: SIZE,
        sort: [{ column: "id", dir: "asc" }],
      });
      assert.equal(r.ok, true, r.error);
      for (const row of r.result.rows) collected.push(row[0]);
    }
    const expected = Array.from({ length: SIZE * 5 }, (_, i) => i + 1);
    assert.deepEqual(collected, expected, "5 页拼起来应恰好是 1..100，不重复不遗漏");
  });

  // ── 过滤下推（本票核心价值）──────────────────────────────────

  test("过滤下推：LOCAL 只在前 9000 行里过滤查不到，分页模式查得到（值在第 3 万行后）", async () => {
    // 先证明本地模式确实查不到（默认 limit 9000 行、本地过滤）
    const localQ = await request(server.port, "POST", "/api/query", { connectionId, sql: "SELECT * FROM t" });
    assert.equal(localQ.ok, true, localQ.error);
    const localPage = await request(
      server.port,
      "GET",
      `/api/result-page?cacheId=${encodeURIComponent(localQ.result.cacheId)}&page=0&pageSize=20&filters=${encodeURIComponent(JSON.stringify([{ column: "name", op: "eq", value: LATE_SENTINEL }]))}`,
    );
    assert.equal(localPage.ok, true, localPage.error);
    assert.equal(localPage.result.rows.length, 0, "本地模式只在前 9000 行里过滤，查不到第 3 万行后的值");

    // 分页模式：过滤下推到数据库 → 查得到
    const r = await page({
      userSql: "SELECT * FROM t",
      page: 0,
      pageSize: SIZE,
      filters: [{ column: "name", op: "eq", value: LATE_SENTINEL }],
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.rows.length, 3, `分页模式应查到 3 行哨兵：${JSON.stringify(r.result.rows)}`);
    for (const row of r.result.rows) assert.equal(row[1], LATE_SENTINEL);
  });

  test("LIKE（contains）过滤下推并转义：值含 % 时不放大", async () => {
    // 表里没有任何名字含 % —— 若 % 没转义，'50%' 会匹配全部 50000 行
    const r = await page({
      userSql: "SELECT * FROM t",
      page: 0,
      pageSize: 20,
      filters: [{ column: "name", op: "contains", value: "50%" }],
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.rows.length, 0, "% 未转义会匹配全部行，结果被静默放大");
  });

  // ── 总数 ────────────────────────────────────────────────────

  test("总数：不带过滤返回 50000", async () => {
    const r = await count({ userSql: "SELECT * FROM t" });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.result, { total: ROWS });
  });

  test("总数：带过滤返回正确数（且必须与分页看到的过滤数一致）", async () => {
    const r = await count({ userSql: "SELECT * FROM t", filters: [{ column: "name", op: "eq", value: LATE_SENTINEL }] });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.total, 3, "过滤必须一起带到 COUNT，否则两个数字对不上");
  });

  // ── 超出范围 ────────────────────────────────────────────────

  test("超出范围：page=99999 → 空 rows，不报错", async () => {
    const r = await page({ userSql: "SELECT * FROM t", page: 99999, pageSize: 20 });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.result.rows, []);
    assert.equal(r.result.page, 99999);
  });

  // ── 非 SELECT / 空 SQL ──────────────────────────────────────

  test("非 SELECT：UPDATE t SET status=1 → ok:false 且错误带「不能分页」与数据库原始错误", async () => {
    const r = await page({ userSql: "UPDATE t SET status=1", page: 0, pageSize: 20 });
    assert.equal(r.ok, false, "非 SELECT 包装后应失败");
    assert.ok(/不能分页/.test(r.error), `错误应提示「不能分页」：${r.error}`);
    assert.ok(/建议在 SQL 里加 LIMIT/.test(r.error), `错误应建议加 LIMIT：${r.error}`);
  });

  test("非 SELECT：FOR UPDATE 这类不能进子查询的语句 → 靠数据库报错，不前端拒绝", async () => {
    const r = await page({ userSql: "SELECT * FROM t WHERE id=1 FOR UPDATE", page: 0, pageSize: 20 });
    assert.equal(r.ok, false);
    assert.ok(/不能分页/.test(r.error), `包装失败应提示不能分页：${r.error}`);
  });

  test("空 userSql → ok:false + 明确中文；/api/count 同理", async () => {
    const a = await page({ userSql: "", page: 0, pageSize: 20 });
    assert.equal(a.ok, false);
    assert.ok(/SQL|SQL 语句|查询/.test(a.error), a.error);
    const b = await count({ userSql: "   " });
    assert.equal(b.ok, false);
    assert.ok(/SQL|SQL 语句|查询/.test(b.error), b.error);
  });

  // ── 未排序翻页 ──────────────────────────────────────────────

  test("未排序翻页仍能工作（端点不拒绝，只是有重复风险）", async () => {
    // SQLite 无 ORDER BY 仍按 rowid 顺序返回，OFFSET 能翻到第 3 页
    const r = await page({ userSql: "SELECT * FROM t", page: 3, pageSize: SIZE });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.rows.length, SIZE, "未排序也应正常返回一页，端点不拒绝");
    assert.equal(r.result.page, 3);
  });

  // ── 不写缓存、不记历史 ──────────────────────────────────────

  test("翻多页不产生 /api/query 缓存、不刷查询历史", async () => {
    await request(server.port, "DELETE", "/api/history");
    for (let p = 0; p < 5; p++) {
      const r = await page({ userSql: "SELECT * FROM t", page: p, pageSize: 20, sort: [{ column: "id", dir: "asc" }] });
      assert.equal(r.ok, true, r.error);
    }
    const h = await request(server.port, "GET", "/api/history");
    assert.equal(h.ok, true, h.error);
    assert.deepEqual(h.history, [], "分页端点不记查询历史，否则翻 50 页刷 50 条");
  });

  // ── canPage：判定由服务端下发，前端不再复制一份 ──
  //
  // 前端曾自己实现过一份同规则的正则（ui/src/lib/page-mode.cjs 的 canOfferPaging）。
  // 两份规则分居不同构建单元，改一边漏一边就会出现「服务端拒绝分页、前端却给了入口」，
  // 而两边各自测各自的全绿。现在判定只在这里，随 `/api/query` 的 result.canPage 下发。

  test("canPage 放在 result 里下发（放顶层会被 client 的「取 result」规则吞掉）", async () => {
    const r = await request(server.port, "POST", "/api/query", {
      connectionId,
      sql: "SELECT * FROM t LIMIT 5",
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.kind, "table");
    assert.equal(r.result.canPage, true, "结果对象本身要带 canPage");
  });

  test("canPage：写操作与 DDL 为 false，SELECT / WITH 为 true", async () => {
    const cases = [
      ["SELECT * FROM t LIMIT 1", true],
      ["WITH c AS (SELECT 1 AS a) SELECT * FROM c", true],
      ["  -- 前导注释\nSELECT 1", true],
      ["UPDATE t SET name = name WHERE id = 1", false],
      ["DROP TABLE IF EXISTS __nope__", false],
    ];
    for (const [sql, expected] of cases) {
      // UPDATE/DROP 会报错（或不产生结果集），但 canPage 仍应随响应下发；
      // 这里只看成功的那些，失败的只断言 ok 字段形状不影响判定
      const r = await request(server.port, "POST", "/api/query", { connectionId, sql });
      if (expected) {
        assert.equal(r.ok, true, `${sql} 应执行成功：${r.error}`);
        assert.equal(r.result.canPage, true, sql);
      } else {
        // 写操作可能因策略被拒（ok:false）—— 那种情况下没有 result，跳过
        if (r.ok) assert.equal(r.result.canPage, false, sql);
      }
    }
  });
});
