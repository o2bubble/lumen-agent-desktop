// ── server.cjs 的 SSH 隧道端点契约测试（ticket 01，spec 阶段 4）──
//
// 跑真实 server.cjs + 真实引擎 + 临时 DBX_DATA_DIR，只经 HTTP 断言：
//
//   · set 之后 `dbx_list_connections` 仍能列出该连接（写引擎库没把连接弄坏）
//   · config_json 里出现 transport_layers，其它字段的值不变
//   · 备份 dbx.db → dbx.db.bak-<ts>，最多留 3 份
//   · keyPath 不存在 / 不是文件 → ok:false 且**没写库**（备份数也不增加）
//   · get 往返；layer:null 清空
//
// 运行: cd packages/plugins/dbx && node --test server.tunnel.test.cjs

const { test, describe, before, after } = require("node:test");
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

function readConfig(dbDir, connectionId) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(path.join(dbDir, "dbx.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT config_json FROM connections WHERE id = ?").get(connectionId);
    return row ? JSON.parse(row.config_json) : null;
  } finally {
    db.close();
  }
}

function backups(dir) {
  return fs.readdirSync(dir).filter((f) => /^dbx\.db\.bak-/.test(f)).sort();
}

describe("server.cjs SSH 隧道端点（ticket 01）", () => {
  let server;
  let fixture;
  let dataDir;
  let connectionId;
  let keyPath;

  before(async () => {
    fixture = makeDbFile("tunnel", (db) => db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY)"));
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbx-tunnel-data-"));
    keyPath = path.join(dataDir, "id_ed25519");
    fs.writeFileSync(keyPath, "not a real key");
    server = await startServer(dataDir);
    connectionId = await addSqliteSource(server.port, "tunnel-fixture", fixture.dbPath);
  });

  after(() => {
    server?.child.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  });

  const set = (body) => request(server.port, "POST", "/api/connection-tunnel/set", body);
  const get = (body) => request(server.port, "POST", "/api/connection-tunnel/get", body);
  const valid = () => ({ connectionId, host: "10.0.0.5", port: 22, user: "deploy", keyPath });

  test("get：没有隧道时返回 null", async () => {
    const r = await get({ connectionId });
    assert.equal(r.ok, true);
    assert.equal(r.result.tunnel, null);
  });

  test("set：写库、重启引擎后连接仍在、其它字段不变、备份存在", async () => {
    const before = readConfig(dataDir, connectionId);
    const nBefore = backups(dataDir).length;

    const r = await set(valid());
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.result, { applied: true });

    const after = readConfig(dataDir, connectionId);
    assert.equal(after.transport_layers.length, 1);
    const layer = after.transport_layers[0];
    assert.equal(layer.type, "ssh");
    assert.match(layer.id, /^ssh-[0-9a-f]{12}$/);
    assert.equal(layer.host, "10.0.0.5");
    assert.equal(layer.port, 22);
    assert.equal(layer.user, "deploy");
    assert.equal(layer.key_path, keyPath);
    assert.equal(layer.password, "");
    // 其余字段逐值不变
    const { transport_layers: _drop, ...rest } = after;
    assert.deepEqual(rest, before);

    // 备份：多了一份
    const b = backups(dataDir);
    assert.equal(b.length, nBefore + 1);
    assert.ok(fs.statSync(path.join(dataDir, b[b.length - 1])).size > 0);
  });

  test("set：引擎重启后 list_connections 仍能列出（端点返回 200）", async () => {
    const r = await request(server.port, "GET", "/api/connections", undefined);
    assert.equal(r.ok, true);
    assert.ok(r.connections.some((c) => c.id === connectionId), JSON.stringify(r.connections));
  });

  test("get：往返拿到刚写的 ssh 层", async () => {
    const r = await get({ connectionId });
    assert.equal(r.ok, true);
    assert.equal(r.result.tunnel.host, "10.0.0.5");
    assert.equal(r.result.tunnel.key_path, keyPath);
  });

  test("备份最多留 3 份（连写 4 次）", async () => {
    for (let i = 0; i < 4; i++) {
      const r = await set({ ...valid(), port: 2200 + i });
      assert.equal(r.ok, true);
    }
    assert.equal(backups(dataDir).length, 3);
  });

  test("set：keyPath 不存在 → ok:false 且没写库、没多备份", async () => {
    const before = readConfig(dataDir, connectionId);
    const nBefore = backups(dataDir).length;
    const r = await set({ ...valid(), host: "should-not-land", keyPath: path.join(dataDir, "nope") });
    assert.equal(r.ok, false);
    assert.match(r.error, /不存在/);
    assert.deepEqual(readConfig(dataDir, connectionId), before, "校验失败不能写库");
    assert.equal(backups(dataDir).length, nBefore, "校验失败不能备份（证明没走到写库）");
  });

  test("set：keyPath 是目录 → ok:false 且没写库", async () => {
    const before = readConfig(dataDir, connectionId);
    const r = await set({ ...valid(), keyPath: dataDir });
    assert.equal(r.ok, false);
    assert.match(r.error, /不是文件/);
    assert.deepEqual(readConfig(dataDir, connectionId), before);
  });

  test("set：相对路径 keyPath → ok:false", async () => {
    const r = await set({ ...valid(), keyPath: "./id_ed25519" });
    assert.equal(r.ok, false);
    assert.match(r.error, /绝对路径/);
  });

  test("set：layer:null 清空；get 回到 null", async () => {
    const r = await set({ connectionId, layer: null });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(readConfig(dataDir, connectionId).transport_layers, []);
    assert.equal((await get({ connectionId })).result.tunnel, null);
  });

  // 票据约定的关法（`{ enabled: false }`）当初没实现：它会落进「启用」分支
  // 去校验空 host，报错且关不掉（真机验收踩到）。两种写法现在都认。
  test("set：enabled:false 也能清空（与 layer:null 等价）", async () => {
    assert.equal((await set(valid())).ok, true, "先启用");
    assert.equal((await get({ connectionId })).result.tunnel?.host, valid().host);
    const off = await set({ connectionId, enabled: false });
    assert.equal(off.ok, true, JSON.stringify(off));
    assert.deepEqual(readConfig(dataDir, connectionId).transport_layers, []);
    assert.equal((await get({ connectionId })).result.tunnel, null);
  });

  test("set：未知连接 → ok:false", async () => {
    const r = await set({ ...valid(), connectionId: "00000000-0000-0000-0000-000000000000" });
    assert.equal(r.ok, false);
    assert.match(r.error, /连接/);
  });
});
