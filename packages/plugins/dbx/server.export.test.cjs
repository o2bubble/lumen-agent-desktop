// ── server.cjs 的导出契约测试（ticket 06）──
//
// `GET /api/export?cacheId=&format=csv|json|sql&table=` 必须导出**整个结果集**，
// 不是面板当前页。这里用 45 行的表 + 每页 20 行，断言导出行数是 45。
//
// 运行: cd packages/plugins/dbx && node --test server.export.test.cjs

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {
  makeFixture,
  startServer,
  request,
  call,
  addSqliteSource,
} = require("./test-helpers.cjs");

describe("server.cjs 导出契约（ticket 06）", () => {
  let server;
  let fixture;
  let connectionId;

  before(async () => {
    fixture = makeFixture("export");
    server = await startServer(fixture.dir);
    connectionId = await addSqliteSource(server.port, "导出测试", fixture.dbPath);
  });

  after(() => {
    server?.child.kill();
    try {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    } catch {}
  });

  /** 跑一条查询拿 cacheId（默认每页 20 行 —— pageSize 下限是 20，见 clampPageSize）。 */
  async function query(sql, pageSize = 20) {
    const r = await request(server.port, "POST", "/api/query", { connectionId, sql, pageSize });
    assert.equal(r.ok, true, r.error);
    return r.result;
  }

  const exportUrl = (cacheId, format, table = "t") =>
    `/api/export?cacheId=${encodeURIComponent(cacheId)}&format=${format}&table=${encodeURIComponent(table)}`;

  test("CSV：导出行数 = 缓存总行数（不是 pageSize）", async () => {
    const q = await query("SELECT * FROM t");
    assert.equal(q.rows.length, 20, "面板当前页只有 20 行");
    assert.equal(q.totalRows, 45);

    const r = await request(server.port, "GET", exportUrl(q.cacheId, "csv"), undefined, { raw: true });
    assert.equal(r.status, 200, r.body.slice(0, 200));
    const lines = r.body.split("\r\n");
    assert.equal(lines[0], "id,name,n", "首行是列名");
    assert.equal(lines.length, 1 + 45, "1 行列名 + 45 行数据（不是当前页的 20）");
  });

  test("文件名含表名与时间，且不含非法字符；Content-Disposition 为 attachment", async () => {
    const q = await query("SELECT * FROM t");
    const r = await request(server.port, "GET", exportUrl(q.cacheId, "csv", 'we/ird:*?"<>|t'), undefined, { raw: true });
    assert.equal(r.status, 200);
    const cd = r.headers["content-disposition"] || "";
    assert.match(cd, /^attachment;/, `应为附件下载：${cd}`);
    assert.ok(/\.csv"/.test(cd), `文件名应以 .csv 结尾：${cd}`);
    const fileName = /filename="([^"]+)"/.exec(cd)?.[1] ?? "";
    assert.ok(fileName.includes("irdt") || fileName.includes("we_ird"), `文件名应含表名（已清洗）：${fileName}`);
    assert.ok(!/[\\/:*?"<>|]/.test(fileName), `文件名不应含非法字符：${fileName}`);
    assert.match(fileName, /\d{8}[-_]?\d{4,6}/, `文件名应含时间戳：${fileName}`);
  });

  test("三种格式的 Content-Type 各自正确", async () => {
    const q = await query("SELECT * FROM t");
    const cases = {
      csv: "text/csv",
      json: "application/json",
      sql: "text/plain",
    };
    for (const [fmt, type] of Object.entries(cases)) {
      const r = await request(server.port, "GET", exportUrl(q.cacheId, fmt), undefined, { raw: true });
      assert.equal(r.status, 200, `${fmt}: ${r.body.slice(0, 200)}`);
      const ct = String(r.headers["content-type"] || "");
      assert.ok(ct.startsWith(type), `${fmt} 的 Content-Type 应为 ${type}，实得 ${ct}`);
      assert.match(ct, /charset=utf-8/i, `${fmt} 应声明 UTF-8：${ct}`);
    }
  });

  test("中文内容不乱码（UTF-8）", async () => {
    const q = await query("SELECT '中文·测试' AS s, 1 AS k");
    const r = await request(server.port, "GET", exportUrl(q.cacheId, "csv"), undefined, { raw: true });
    assert.equal(r.status, 200);
    assert.ok(r.body.includes("中文·测试"), `导出内容应为正确的 UTF-8 中文：${r.body.slice(0, 200)}`);
    // 按字节看也必须是 UTF-8 的「中」
    assert.ok(r.buffer.includes(Buffer.from("中文·测试", "utf8")));
  });

  test("JSON 保持类型：数字还是数字，NULL 还是 null", async () => {
    const q = await query("SELECT * FROM t WHERE id = 1 OR id = 4");
    const r = await request(server.port, "GET", exportUrl(q.cacheId, "json"), undefined, { raw: true });
    const parsed = JSON.parse(r.body);
    assert.equal(parsed.length, 2);
    const byId = Object.fromEntries(parsed.map((o) => [o.id, o]));
    assert.equal(byId[1].n, 10);
    assert.equal(typeof byId[1].n, "number");
    assert.equal(byId[4].n, null);
  });

  test("SQL 格式带方言引用：SQLite 用双引号", async () => {
    const q = await query("SELECT * FROM t WHERE id = 1");
    const r = await request(server.port, "GET", exportUrl(q.cacheId, "sql"), undefined, { raw: true });
    assert.equal(r.status, 200, r.body.slice(0, 200));
    assert.match(r.body, /^INSERT INTO "t" \("id", "name", "n"\) VALUES \(1, 'Banana', 10\);$/m,
      `应为 SQLite 引用的 INSERT：${r.body.slice(0, 200)}`);
  });

  // ── csv-excel（ticket 04）：内容与 csv 一致，文件头加 UTF-8 BOM ──
  // BOM 是**传输层**的事：加的应该是 server.cjs 的 /api/export，不是 export-serialize。
  // 三条断言各管一件事：有 BOM / 没有 BOM / 除 BOM 外逐字节相同 —— 少一条都可能
  // 让「顺手给两边都加」或「内容被改坏」蒙混过关。

  test("csv-excel：响应前三个字节是 UTF-8 BOM（EF BB BF）", async () => {
    const q = await query("SELECT * FROM t");
    const r = await request(server.port, "GET", exportUrl(q.cacheId, "csv-excel"), undefined, { raw: true });
    assert.equal(r.status, 200, r.body.slice(0, 200));
    const first3 = r.buffer.subarray(0, 3);
    assert.deepEqual([...first3], [0xef, 0xbb, 0xbf], `应为 EF BB BF，实得 ${[...first3].map((b) => b.toString(16)).join(" ")}`);
  });

  test("csv：响应前三个字节不是 BOM（防止顺手给 csv 也加）", async () => {
    const q = await query("SELECT * FROM t");
    const r = await request(server.port, "GET", exportUrl(q.cacheId, "csv"), undefined, { raw: true });
    assert.equal(r.status, 200);
    const first3 = [...r.buffer.subarray(0, 3)];
    assert.notDeepEqual(first3, [0xef, 0xbb, 0xbf], `csv 不应有 BOM，实得 ${first3.map((b) => b.toString(16)).join(" ")}`);
    // 且首字节直接是列名「id」的 i（0x69）—— 内容不变
    assert.equal(first3[0], 0x69, `csv 应直接以列名开头，实得 ${r.buffer.subarray(0, 8).toString("utf8")}`);
  });

  test("csv 与 csv-excel：去掉 BOM 后逐字节相同", async () => {
    const q = await query("SELECT * FROM t");
    const plain = await request(server.port, "GET", exportUrl(q.cacheId, "csv"), undefined, { raw: true });
    const excel = await request(server.port, "GET", exportUrl(q.cacheId, "csv-excel"), undefined, { raw: true });
    assert.equal(plain.status, 200);
    assert.equal(excel.status, 200);
    assert.deepEqual(excel.buffer.subarray(3), plain.buffer, "csv-excel 去掉前 3 字节 BOM 后应与 csv 完全一致");
  });

  test("csv-excel：中文导出后 BOM 不混进第一个单元格数据", async () => {
    // 用中文列名 + 中文值，按 utf8 读回来第一个字符不能是 \ufeff 跟着内容
    const q = await query("SELECT '中文·测试' AS 名称, 1 AS k");
    const r = await request(server.port, "GET", exportUrl(q.cacheId, "csv-excel"), undefined, { raw: true });
    assert.equal(r.status, 200);
    const text = r.buffer.toString("utf8");
    // BOM 在最前，紧跟的是列名「名称」的「名」；BOM 只在文件头出现一次
    assert.equal(text.charCodeAt(0), 0xfeff, "第一个字符应是 BOM");
    assert.equal(text[1], "名", `BOM 之后应直接是列名首字：${JSON.stringify(text.slice(0, 8))}`);
    assert.ok(!text.slice(1).includes("\ufeff"), "BOM 不应出现在文件头之外");
    assert.ok(text.includes("中文·测试"), "中文内容应完整");
  });

  test("非法 format → 400", async () => {
    const q = await query("SELECT * FROM t");
    const r = await request(server.port, "GET", exportUrl(q.cacheId, "xlsx"), undefined, { raw: true });
    assert.equal(r.status, 400);
    assert.ok(JSON.parse(r.body).error);
  });

  test("cacheId 过期 → 可读错误（不是 500），且带失败状态码", async () => {
    const r = await request(server.port, "GET", exportUrl("r999999", "csv"), undefined, { raw: true });
    assert.ok(r.status >= 400 && r.status < 500, `过期缓存应是 4xx，实得 ${r.status}`);
    const body = JSON.parse(r.body);
    assert.equal(body.ok, false);
    assert.match(String(body.error), /过期|重新执行/, `错误应可读：${body.error}`);
  });

  test("缓存在导出前被淘汰（超过 3 份）→ 同样给可读错误", async () => {
    const first = await query("SELECT * FROM t");
    for (let i = 0; i < 3; i++) await query("SELECT * FROM t");
    const r = await request(server.port, "GET", exportUrl(first.cacheId, "csv"), undefined, { raw: true });
    assert.ok(r.status >= 400 && r.status < 500);
    assert.match(String(JSON.parse(r.body).error), /过期|重新执行/);
  });

  test("缺少 cacheId 或 format → 400", async () => {
    const noCache = await request(server.port, "GET", "/api/export?format=csv&table=t", undefined, { raw: true });
    assert.equal(noCache.status, 400);
    const noFormat = await request(server.port, "GET", "/api/export?cacheId=r1&table=t", undefined, { raw: true });
    assert.equal(noFormat.status, 400);
  });
});
