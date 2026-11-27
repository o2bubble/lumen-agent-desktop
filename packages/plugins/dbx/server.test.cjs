// ── server.cjs 的 HTTP 契约测试 ──
//
// 跑真实的 server.cjs + 真实内嵌引擎 + 临时 SQLite 库，通过 HTTP 断言 JSON 契约。
// 测的是「面板调用接口能得到什么」，不是内部实现 —— 重构内部结构时断言应照样通过。
//
// 运行: cd packages/plugins/dbx && node --test server.test.cjs
//
// ⚠️ `DBX_DATA_DIR` 指到临时目录：否则会写进仓库里的 `.data/`，把开发者的
// 真实连接配置搅进测试（实测踩到过）。

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const PLUGIN_DIR = __dirname;

/**
 * 造一个 45 行的表。
 *
 * 行数选 45 是因为 `pageSize` 下限是 20（见 server.cjs 的 clampPageSize）：
 * 行数太少就永远只有一页，分页断言等于没测。
 *
 * 数据设计得能同时验证三件事：
 *   · n 列有 9 / 10 / 100，能区分数值排序与字典序
 *   · 有一行 n 为 NULL，能验证 NULL 排末尾
 *   · name 有大小写，能验证 contains 不区分大小写
 */
function makeFixture(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dbx-srv-${tag}-`));
  const dbPath = path.join(dir, "test.db");
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT, n INTEGER)");
  const ins = db.prepare("INSERT INTO t(id,name,n) VALUES (?,?,?)");
  ins.run(1, "Banana", 10);
  ins.run(2, "apple", 9);
  ins.run(3, "cherry", 100);
  ins.run(4, "nullish", null);
  for (let i = 5; i <= 45; i++) ins.run(i, `row${i}`, i);
  db.close();
  return { dir, dbPath };
}

function startServer(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["server.cjs"], {
      cwd: PLUGIN_DIR,
      env: { ...process.env, DBX_DATA_DIR: dataDir, DBX_SECRET_KEY: "5".repeat(64) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error("插件进程 30 秒内没有报告端口"));
    }, 30000);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      const m = /PLUGIN_PORT=(\d+)/.exec(chunk);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ child, port: Number(m[1]) });
      }
    });
    child.stderr.on("data", () => {});
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`插件进程提前退出，code=${code}`));
    });
  });
}

function request(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: urlPath,
        method,
        headers: payload
          ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(new Error(`响应不是 JSON: ${raw.slice(0, 200)}`));
          }
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe("server.cjs HTTP 契约（排序 / 过滤）", () => {
  let server;
  let fixture;
  let connectionId;

  before(async () => {
    fixture = makeFixture("sort");
    server = await startServer(fixture.dir);

    const add = await request(server.port, "POST", "/__mcp", {
      tool: "dbx_add_source",
      args: { name: "fixture", dbType: "sqlite", host: fixture.dbPath, port: 0 },
    });
    assert.equal(add.ok, true, add.error);

    const list = await request(server.port, "POST", "/__mcp", {
      tool: "dbx_list_sources",
      args: {},
    });
    // 返回是「· **名字** … \n  id: `uuid`」的列表；表格形态也一并认
    const text = list.text ?? list.data ?? "";
    const m =
      /id:\s*`([0-9a-f-]{36})`/.exec(text) ?? /\|\s*([0-9a-f-]{36})\s*\|/.exec(text);
    assert.ok(m, `连接列表里没有 id: ${String(text).slice(0, 300)}`);
    connectionId = m[1];
  });

  after(() => {
    server?.child.kill();
    try {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    } catch {}
  });

  test("不带排序过滤时行为与改造前一致（向后兼容）", async () => {
    const r = await request(server.port, "POST", "/api/query", {
      connectionId,
      sql: "SELECT * FROM t",
      pageSize: 20,
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.totalRows, 45);
    assert.equal(r.result.totalPages, 3, "45 行 / 每页 20 行 = 3 页");
    assert.equal(r.result.page, 0);
    assert.equal(r.result.rows.length, 20);
    assert.deepEqual(r.result.sort, []);
    assert.deepEqual(r.result.filters, []);
  });

  test("按数值列排序：10 排在 9 之后（不是字典序）", async () => {
    const r = await request(server.port, "POST", "/api/query", {
      connectionId,
      sql: "SELECT * FROM t",
      pageSize: 200,
      sort: [{ column: "n", dir: "asc" }],
    });
    assert.equal(r.ok, true, r.error);
    const ns = r.result.rows.map((row) => row[2]).filter((v) => v !== null);
    // 整体必须单调不减。表里 n 有重复（id=2 与 id=9 都是 9），所以不能断言
    // "10 紧跟 9" —— 断言的是**整个序列按数值有序**，字典序会在 100 那里破功。
    for (let i = 1; i < ns.length; i++) {
      assert.ok(ns[i - 1] <= ns[i], `第 ${i} 位乱序：${ns[i - 1]} > ${ns[i]}（数值：${JSON.stringify(ns.slice(0, 12))}…）`);
    }
    // 字典序的典型破功点：10 会被排到 100 之后，且 9 会排在 10 之后
    assert.ok(ns.indexOf(9) < ns.indexOf(10), "9 应在 10 之前（字典序会把 10 排在 9 前）");
    assert.ok(ns.indexOf(10) < ns.indexOf(100), "10 应在 100 之前（字典序反之）");
  });

  test("NULL 排在末尾（升降序都一样）", async () => {
    const asc = await request(server.port, "POST", "/api/query", {
      connectionId,
      sql: "SELECT * FROM t",
      pageSize: 200,
      sort: [{ column: "n", dir: "asc" }],
    });
    const desc = await request(server.port, "POST", "/api/query", {
      connectionId,
      sql: "SELECT * FROM t",
      pageSize: 200,
      sort: [{ column: "n", dir: "desc" }],
    });
    assert.equal(asc.result.rows.at(-1)[2], null, "升序时 NULL 应在末尾");
    assert.equal(desc.result.rows.at(-1)[2], null, "降序时 NULL 也应在末尾");
  });

  test("翻页时顺序连续：第 0 页与第 1 页拼起来仍是升序", async () => {
    const sort = [{ column: "n", dir: "asc" }];
    const first = await request(server.port, "POST", "/api/query", {
      connectionId,
      sql: "SELECT * FROM t",
      pageSize: 20,
      sort,
    });
    assert.equal(first.ok, true, first.error);
    const sortParam = encodeURIComponent(JSON.stringify(sort));
    const second = await request(
      server.port,
      "GET",
      `/api/result-page?cacheId=${first.result.cacheId}&page=1&pageSize=20&sort=${sortParam}`,
    );
    assert.equal(second.ok, true, second.error);

    const ns = [...first.result.rows, ...second.result.rows]
      .map((row) => row[2])
      .filter((v) => v !== null);
    const sorted = [...ns].sort((a, b) => a - b);
    assert.deepEqual(ns, sorted, "两页拼起来必须保持升序（先切页再排序会破坏它）");
  });

  test("过滤后 totalRows 变小，unfilteredRows 保留原始数", async () => {
    const r = await request(server.port, "POST", "/api/query", {
      connectionId,
      sql: "SELECT * FROM t",
      pageSize: 200,
      filters: [{ column: "n", op: "gte", value: 100 }],
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.totalRows, 1, "n>=100 只有 cherry 一行（NULL 不比大小）");
    assert.equal(r.result.unfilteredRows, 45, "原始行数应保留");
  });

  test("contains 过滤不区分大小写", async () => {
    const mk = (v) =>
      request(server.port, "POST", "/api/query", {
        connectionId,
        sql: "SELECT * FROM t",
        pageSize: 200,
        filters: [{ column: "name", op: "contains", value: v }],
      });
    const upper = await mk("BANANA");
    const lower = await mk("banana");
    assert.equal(upper.result.totalRows, 1, "大写查询应命中 Banana");
    assert.equal(lower.result.totalRows, 1, "小写查询也应命中 Banana");
  });

  test("非法 JSON 参数报错，不静默当成空条件", async () => {
    const r = await request(
      server.port,
      "GET",
      `/api/result-page?cacheId=bogus&sort=${encodeURIComponent("{not json")}`,
    );
    assert.equal(r.ok, false, "非法参数不该被当成无参数");
    assert.ok(r.error && r.error.length > 0);
  });
});
