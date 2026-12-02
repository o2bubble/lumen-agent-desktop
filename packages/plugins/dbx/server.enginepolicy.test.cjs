// ── 引擎访问策略端点契约测试（ticket 03）─────────────────────────
//
// 跑真实 server.cjs + 真实引擎 + 临时 DBX_DATA_DIR，只经 HTTP 断言：
//
//   · GET 默认 full（含 pluginPolicy 给界面解释两层关系）
//   · PUT read → GET 是 read；重启引擎后再 GET 仍是 read（不被写回 full）
//   · 只改 defaultAccess：visibility/pluginToolsMode/settings_json 其它键原样
//   · 非法档位 400 且库文件不变
//
// 运行: cd packages/plugins/dbx && DBX_DATA_DIR=$(mktemp -d) node --test server.enginepolicy.test.cjs
//
// ⚠️ 必须用临时 DBX_DATA_DIR，否则改写开发者真实的 dbx.db。

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { startServer, request, call, makeFixture, addSqliteSource } = require("./test-helpers.cjs");

const PLUGIN_DIR = __dirname;

/** 造一个带 `mcp_access_policy` 的 dbx.db（模拟引擎已有库），返回 dataDir。 */
function makeDataDirWithPolicy(tag, policy, extraSettings = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `dbx-ep-${tag}-`));
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(path.join(dataDir, "dbx.db"));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS app_settings (id INTEGER PRIMARY KEY, settings_json TEXT)");
    db.prepare("INSERT OR REPLACE INTO app_settings (id, settings_json) VALUES (1, ?)")
      .run(JSON.stringify({ mcp_access_policy: policy, ...extraSettings }));
  } finally {
    db.close();
  }
  return dataDir;
}

/** 直接读库里的 settings_json（断言「文件没变 / 只改了哪一项」）。 */
function readSettings(dataDir) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(path.join(dataDir, "dbx.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT settings_json FROM app_settings WHERE id = 1").get();
    return row?.settings_json ?? null;
  } finally {
    db.close();
  }
}

// rules 是引擎自己的内部语法（除 target 外还有插件不了解的必填字段），
// 本票不碰它 —— 用一个合法空数组，其余非默认字段用来证明「只改 defaultAccess」。
const FULL_POLICY = {
  version: 2,
  defaultAccess: "full",
  visibility: "selected",
  rules: [],
  pluginToolsMode: "manual",
};

async function stop(server) {
  if (!server) return;
  server.child.kill();
  await new Promise((r) => {
    if (server.child.exitCode !== null) return r();
    server.child.once("exit", r);
    setTimeout(r, 3000).unref();
  });
}

describe("GET /api/engine-policy", () => {
  test("新库 → 默认 full；pluginPolicy 给插件自己的三档默认", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbx-ep-fresh-"));
    const s = await startServer(dataDir);
    try {
      const r = await request(s.port, "GET", "/api/engine-policy");
      assert.equal(r.ok, true, r.error);
      assert.equal(r.result.defaultAccess, "full");
      assert.deepEqual(r.result.pluginPolicy, { read: "allow", write: "allow", danger: "ask" });
    } finally {
      await stop(s);
    }
  });
});

describe("PUT /api/engine-policy", () => {
  let dataDir;
  let server;

  before(async () => {
    dataDir = makeDataDirWithPolicy("roundtrip", FULL_POLICY, { future_key: { a: 1 } });
    server = await startServer(dataDir);
  });
  after(() => stop(server));

  test("引擎已连过、再重启后再 GET 仍是 read（启动路径不写回 full）", async () => {
    // 先在 full 档把引擎真正跑起来（连一个库 → 触发首启路径）。
    // 必须排在收紧之前：read 档下引擎会拦「加连接」（MCP_READ_ONLY），这是引擎
    // 档位真正生效的旁证，不是本用例的前提。
    const { dbPath } = makeFixture("ep-restart");
    await addSqliteSource(server.port, "ep-restart", dbPath);
    // 收紧档位（PUT 会 stop+start 重启引擎）
    const put = await request(server.port, "PUT", "/api/engine-policy", { defaultAccess: "read" });
    assert.equal(put.ok, true, put.error);
    const get = await request(server.port, "GET", "/api/engine-policy");
    assert.equal(get.result.defaultAccess, "read", "重启后被写回 full 了");

    // 另起一个**全新进程**指向同一个 dataDir：首启路径再次经过，仍不能改档位
    const s2 = await startServer(dataDir);
    try {
      const r = await request(s2.port, "GET", "/api/engine-policy");
      assert.equal(r.result.defaultAccess, "read", "新进程启动时被写回 full 了");
    } finally {
      await stop(s2);
    }
  });

  test("PUT read → { restarted: true }；GET 是 read", async () => {
    // 上一个用例已把档位设成 read；再 PUT 一次挡回 write 再设 read 不必要，
    // 这里用 write 走一遍完整往返，最后回到 read 供后续断言。
    const put = await request(server.port, "PUT", "/api/engine-policy", { defaultAccess: "write" });
    assert.equal(put.ok, true, put.error);
    assert.deepEqual(put.result, { restarted: true });

    const get = await request(server.port, "GET", "/api/engine-policy");
    assert.equal(get.result.defaultAccess, "write");

    // 回到 read（后续用例断言库里的档位是 read）
    const back = await request(server.port, "PUT", "/api/engine-policy", { defaultAccess: "read" });
    assert.equal(back.ok, true, back.error);
  });

  test("只改 defaultAccess：visibility/pluginToolsMode/settings_json 其它键原样", () => {
    const json = JSON.parse(readSettings(dataDir));
    assert.deepEqual(json.mcp_access_policy, { ...FULL_POLICY, defaultAccess: "read" });
    assert.deepEqual(json.future_key, { a: 1 }, "插件不认识的键必须保留");
  });

  test("非法档位 400，且库文件逐字节不变", async () => {
    const before = fs.readFileSync(path.join(dataDir, "dbx.db"));
    const beforeJson = readSettings(dataDir);
    for (const bad of ["admin", "", null, undefined, 3]) {
      const r = await request(server.port, "PUT", "/api/engine-policy", { defaultAccess: bad });
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.match(r.error, /defaultAccess/);
    }
    assert.deepEqual(fs.readFileSync(path.join(dataDir, "dbx.db")), before, "非法请求不该动库");
    assert.equal(readSettings(dataDir), beforeJson);
  });
});

describe("ensureWritePolicy 尊重用户设置（ticket 03 钉住）", () => {
  test("已有策略时首启不写 full：新库引擎启动后档位仍是用户设的 write", async () => {
    const dataDir = makeDataDirWithPolicy("respect", { ...FULL_POLICY, defaultAccess: "write" });
    // 引擎需要一个连接才会建/读策略相关表 —— 直接起服务并连一个库
    const s = await startServer(dataDir);
    try {
      const { dbPath } = makeFixture("ep-respect");
      await addSqliteSource(s.port, "ep-respect", dbPath);
      const get = await request(s.port, "GET", "/api/engine-policy");
      assert.equal(get.result.defaultAccess, "write", "ensureWritePolicy 把用户设置覆盖成 full 了");
      const json = JSON.parse(readSettings(dataDir));
      assert.deepEqual(json.mcp_access_policy, { ...FULL_POLICY, defaultAccess: "write" });
    } finally {
      await stop(s);
    }
  });
});

// 保证 PLUGIN_DIR / spawn 引用不被 lint 误判（其它契约测试同款写法）
void PLUGIN_DIR;
void spawn;
