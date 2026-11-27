// ── POST /api/explain 契约测试 ──
//
// 真起 server.cjs + 真引擎 + 临时 SQLite 库。夹具带索引（idx_orders_user），
// 让「走索引」与「全表扫」各有一条能触发对应信号的真实语句。
//
// 安全边界是本组最重要的一条：EXPLAIN 前缀拼在用户 SQL 前面，
// `SELECT 1; DROP TABLE users` 的后半段会被引擎真的执行 —— 必须在校验层挡住。

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  makeDbFile,
  startServer,
  request,
  addSqliteSource,
} = require("./test-helpers.cjs");

let child;
let port;
let dataDir;
let dbDir;
let connId;

function walkWarnings(node, out = []) {
  if (!node) return out;
  for (const w of node.warnings || []) out.push(w);
  for (const c of node.children || []) walkWarnings(c, out);
  return out;
}

before(async () => {
  const fx = makeDbFile("explain", (db) => {
    db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT)");
    db.exec("CREATE TABLE orders(id INTEGER PRIMARY KEY, user_id INTEGER, amount INTEGER)");
    const u = db.prepare("INSERT INTO users(id,name) VALUES (?,?)");
    for (let i = 1; i <= 50; i++) u.run(i, `u${i}`);
    const o = db.prepare("INSERT INTO orders(id,user_id,amount) VALUES (?,?,?)");
    for (let i = 1; i <= 50; i++) o.run(i, (i % 50) + 1, i * 10);
    db.exec("CREATE INDEX idx_orders_user ON orders(user_id)");
  });
  dbDir = fx.dir;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbx-srv-explain-data-"));
  const s = await startServer(dataDir);
  child = s.child;
  port = s.port;
  connId = await addSqliteSource(port, "fx", fx.dbPath);
});

after(() => {
  if (child) child.kill();
  for (const d of [dataDir, dbDir]) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

const explain = (body) => request(port, "POST", "/api/explain", body);

test("走索引的查询：ok、root 非空、dialect=sqlite", async () => {
  const r = await explain({
    connectionId: connId,
    sql: "SELECT * FROM orders WHERE user_id = 1",
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.plan.dialect, "sqlite");
  assert.ok(r.plan.root, "root 不应为空");
});

test("走索引的查询不带 full-scan 警告", async () => {
  const r = await explain({
    connectionId: connId,
    sql: "SELECT * FROM orders WHERE user_id = 1",
  });
  assert.equal(r.ok, true);
  assert.ok(!walkWarnings(r.plan.root).includes("full-scan"));
});

test("全表扫：树上出现 full-scan 警告", async () => {
  const r = await explain({ connectionId: connId, sql: "SELECT * FROM orders" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.plan.root, "root 不应为空");
  assert.ok(walkWarnings(r.plan.root).includes("full-scan"), `warnings=${walkWarnings(r.plan.root)}`);
});

test("多语句被拒（安全边界）", async () => {
  const r = await explain({ connectionId: connId, sql: "SELECT 1; DROP TABLE users" });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match(r.error, /单条语句/);
});

test("DDL 被拒", async () => {
  const r = await explain({ connectionId: connId, sql: "DROP TABLE users" });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.ok(r.error.length > 0);
});

test("连接不存在 → ok:false", async () => {
  const r = await explain({
    connectionId: "00000000-0000-0000-0000-000000000000",
    sql: "SELECT * FROM orders",
  });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.ok(r.error.length > 0);
});

test("raw 是非空字符串", async () => {
  const r = await explain({ connectionId: connId, sql: "SELECT * FROM orders WHERE user_id = 1" });
  assert.equal(r.ok, true);
  assert.equal(typeof r.plan.raw, "string");
  assert.ok(r.plan.raw.length > 0);
});
