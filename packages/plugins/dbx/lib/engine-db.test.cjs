// ── 引擎库读写协议（lib/engine-db.cjs）──────────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test lib/engine-db.test.cjs
//
// 真 sqlite 临时库 + 假 stopEngine（记录调用顺序），不碰引擎子进程：
// 这里要验的是协议本身 —— 先停后备份、备份是改动前的内容、失败即回滚、
// 只读不加停引擎。

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const { createEngineDb } = require("./engine-db.cjs");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "dbx-enginedb-"));
}

/** 固定起点、每次 +1ms 的时钟 —— 备份文件名不会撞。 */
function clock() {
  let n = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, n++));
}

/** 建一个含 kv(id, v) 的库，写入初始值。 */
function makeDb(dir, value) {
  const db = new DatabaseSync(path.join(dir, "dbx.db"));
  try {
    db.exec("CREATE TABLE kv (id INTEGER PRIMARY KEY, v TEXT)");
    db.prepare("INSERT INTO kv (id, v) VALUES (1, ?)").run(value);
  } finally {
    db.close();
  }
}

function readValue(dir) {
  const db = new DatabaseSync(path.join(dir, "dbx.db"), { readOnly: true });
  try {
    return db.prepare("SELECT v FROM kv WHERE id = 1").get()?.v ?? null;
  } finally {
    db.close();
  }
}

function readBackupValue(bakPath) {
  const db = new DatabaseSync(bakPath, { readOnly: true });
  try {
    return db.prepare("SELECT v FROM kv WHERE id = 1").get()?.v ?? null;
  } finally {
    db.close();
  }
}

function backups(dir) {
  return fs.readdirSync(dir).filter((f) => /^dbx\.db\.bak-/.test(f)).sort();
}

function makeStore(dir, extra = {}) {
  const events = [];
  const store = createEngineDb({
    dir,
    stopEngine: async () => { events.push("stop"); },
    now: clock(),
    ...extra,
  });
  return { store, events };
}

// ── 协议顺序 ────────────────────────────────────────────────────

test("withDb：先停引擎，再备份，最后才让 mutator 碰库", async () => {
  const dir = tmpDir();
  makeDb(dir, "v1");
  const { store, events } = makeStore(dir);

  await store.withDb((db) => {
    events.push("mutate");
    assert.equal(backups(dir).length, 1, "进 mutator 时备份必须已经存在");
    db.prepare("UPDATE kv SET v = 'v2' WHERE id = 1").run();
  });

  assert.deepEqual(events, ["stop", "mutate"]);
});

test("withDb：备份里是**改动前**的内容", async () => {
  const dir = tmpDir();
  makeDb(dir, "before");
  const { store } = makeStore(dir);

  const { backup } = await store.withDb((db, meta) => {
    db.prepare("UPDATE kv SET v = 'after' WHERE id = 1").run();
    return meta;
  });

  assert.equal(readValue(dir), "after");
  assert.ok(backup, "应返回备份路径");
  assert.equal(readBackupValue(backup), "before");
});

test("withDb：mutator 返回值原样透传（含 async mutator）", async () => {
  const dir = tmpDir();
  makeDb(dir, "v1");
  const { store } = makeStore(dir);

  const out = await store.withDb(async (db) => {
    db.prepare("UPDATE kv SET v = 'v2' WHERE id = 1").run();
    return { ok: 42 };
  });
  assert.deepEqual(out, { ok: 42 });
  assert.equal(readValue(dir), "v2");
});

// ── 回滚 ────────────────────────────────────────────────────────

test("withDb：mutator 抛错 → 整段回滚、错误原样抛、库仍可用", async () => {
  const dir = tmpDir();
  makeDb(dir, "v1");
  const { store } = makeStore(dir);

  await assert.rejects(
    store.withDb((db) => {
      db.prepare("UPDATE kv SET v = 'v2' WHERE id = 1").run();
      throw new Error("模拟写入失败");
    }),
    /模拟写入失败/,
  );

  assert.equal(readValue(dir), "v1", "第一条改动也必须回滚");
  // 回滚后仍能正常再写
  await store.withDb((db) => db.prepare("UPDATE kv SET v = 'v3' WHERE id = 1").run());
  assert.equal(readValue(dir), "v3");
});

test("withDb：失败时备份仍在（它发生在改动之前，是预期内的副作用）", async () => {
  const dir = tmpDir();
  makeDb(dir, "v1");
  const { store } = makeStore(dir);

  await assert.rejects(store.withDb(() => { throw new Error("x"); }), /x/);
  assert.equal(backups(dir).length, 1);
  assert.equal(readBackupValue(path.join(dir, backups(dir)[0])), "v1");
});

// ── 备份策略 ────────────────────────────────────────────────────

test("withDb：库文件不存在 → 不造空备份，仍能建库并写", async () => {
  const dir = tmpDir();
  const { store } = makeStore(dir);

  const { backup } = await store.withDb((db, meta) => {
    db.exec("CREATE TABLE kv (id INTEGER PRIMARY KEY, v TEXT)");
    db.prepare("INSERT INTO kv (id, v) VALUES (1, 'first')").run();
    return meta;
  });

  assert.equal(backup, null, "首次创建不应有备份");
  assert.deepEqual(backups(dir), []);
  assert.equal(readValue(dir), "first");
});

test("withDb：备份只留最近 keep 份（按时间序删最旧）", async () => {
  const dir = tmpDir();
  makeDb(dir, "v0");
  const { store } = makeStore(dir, { keep: 2 });

  for (const v of ["v1", "v2", "v3", "v4"]) {
    await store.withDb((db) => db.prepare("UPDATE kv SET v = ? WHERE id = 1").run(v));
  }

  const left = backups(dir);
  assert.equal(left.length, 2);
  // 剩下的是最后两次的备份：v2（第 3 次写之前）与 v3（第 4 次写之前）
  assert.equal(readBackupValue(path.join(dir, left[0])), "v2");
  assert.equal(readBackupValue(path.join(dir, left[1])), "v3");
});

// ── 只读 ────────────────────────────────────────────────────────

test("read：只读打开，**不停引擎**；写入尝试会被拒绝", async () => {
  const dir = tmpDir();
  makeDb(dir, "v1");
  const { store, events } = makeStore(dir);

  const v = store.read((db) => db.prepare("SELECT v FROM kv WHERE id = 1").get().v);
  assert.equal(v, "v1");
  assert.deepEqual(events, [], "只读路径不应触达 stopEngine");

  assert.throws(() => store.read((db) => db.prepare("UPDATE kv SET v = 'x'").run()), /readonly/i);
});

test("read：库不存在时抛（由调用方决定怎么解释）", () => {
  const dir = tmpDir();
  const { store } = makeStore(dir);
  assert.throws(() => store.read((db) => db.prepare("SELECT 1").get()));
});

// ── 构造校验 ────────────────────────────────────────────────────

test("createEngineDb：缺 stopEngine → TypeError（不允许「边跑边写」）", () => {
  assert.throws(() => createEngineDb({ dir: tmpDir() }), /stopEngine/);
});

test("createEngineDb：缺 dir → TypeError", () => {
  assert.throws(() => createEngineDb({ stopEngine: async () => {} }), /dir/);
});
