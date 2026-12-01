// ── AI 安全闸门的纯逻辑 ─────────────────────────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test --test-concurrency=1 lib/ai-safety.test.mjs
//
// 只测公开接缝：策略解析 / 危险判定 / 审批状态机。不碰文件系统、不碰网络 ——
// 读写 ai-safety.json 由调用方（server.cjs）做，这里只收字符串。

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  defaultPolicy,
  parsePolicy,
  effectivePolicy,
  setConnectionAction,
  classifyRedisCommand,
  classifySql,
  classifyBatch,
  createApprovalQueue,
} = require("./ai-safety.cjs");

// ── 策略解析 ──────────────────────────────────────────────────────

test("默认策略：读/写放行，危险要问", () => {
  assert.deepEqual(effectivePolicy(defaultPolicy(), "any"), {
    read: "allow",
    write: "allow",
    danger: "ask",
  });
});

test("parsePolicy：合法文件原样采用（未覆盖的连接取默认）", () => {
  const p = parsePolicy(
    JSON.stringify({
      version: 1,
      default: { read: "allow", write: "ask", danger: "deny" },
      connections: { c1: { danger: "allow" } },
    }),
  );
  assert.deepEqual(effectivePolicy(p, "c1"), { read: "allow", write: "ask", danger: "allow" });
  assert.deepEqual(effectivePolicy(p, "other"), { read: "allow", write: "ask", danger: "deny" });
});

test("parsePolicy：连接只覆盖出现的字段", () => {
  const p = parsePolicy(JSON.stringify({ version: 1, connections: { c1: { danger: "deny" } } }));
  assert.deepEqual(effectivePolicy(p, "c1"), { read: "allow", write: "allow", danger: "deny" });
});

test("parsePolicy：文件缺失（空串/null）→ 回落默认", () => {
  for (const raw of ["", null, undefined]) {
    assert.deepEqual(parsePolicy(raw), defaultPolicy(), String(raw));
  }
});

test("parsePolicy：JSON 损坏 → 整体回落默认，不采用文件里的部分内容", () => {
  const p = parsePolicy('{"version":1,"default":{"danger":"allow"},');
  assert.deepEqual(p, defaultPolicy());
});

test("parsePolicy：未知 version → 整体回落默认", () => {
  const p = parsePolicy(JSON.stringify({ version: 2, default: { danger: "allow" } }));
  assert.deepEqual(p, defaultPolicy());
});

test("parsePolicy：任一字段非法 → 整体回落默认（fail closed）", () => {
  const p = parsePolicy(
    JSON.stringify({ version: 1, default: { danger: "allow" }, connections: { c1: { write: "maybe" } } }),
  );
  assert.deepEqual(p, defaultPolicy());
  // 不是「采用 default 里的 danger:allow 再丢掉坏连接」
  assert.equal(effectivePolicy(p, "c1").danger, "ask");
});

test("setConnectionAction：返回新对象，不改原对象", () => {
  const before = parsePolicy(JSON.stringify({ version: 1 }));
  const after = setConnectionAction(before, "c1", "danger", "deny");
  assert.deepEqual(effectivePolicy(before, "c1"), {
    read: "allow",
    write: "allow",
    danger: "ask",
  });
  assert.equal(effectivePolicy(after, "c1").danger, "deny");
  assert.notEqual(before, after);
});

test("setConnectionAction：非法 action 抛错", () => {
  assert.throws(() => setConnectionAction(defaultPolicy(), "c1", "danger", "maybe"), /action/);
});

test("setConnectionAction：未知 tier 抛错", () => {
  assert.throws(() => setConnectionAction(defaultPolicy(), "c1", "writes", "allow"), /tier/);
});

// 「总是允许」的落盘路径就是这一条：从默认策略出发设置 → 序列化 → 再解析。
// 两个形状不一致时覆盖会静默丢失（曾经真的如此），所以必须端到端走一遍。
test("往返：从 defaultPolicy 设置的连接覆盖，落盘再解析后仍然生效", () => {
  const saved = setConnectionAction(defaultPolicy(), "c1", "danger", "allow");
  const reloaded = parsePolicy(JSON.stringify(saved));
  assert.equal(effectivePolicy(reloaded, "c1").danger, "allow");
  // 未覆盖的连接不受影响
  assert.equal(effectivePolicy(reloaded, "c2").danger, "ask");
});

// ── Redis 危险判定 ────────────────────────────────────────────────

test("Redis：危险名单命中（大写 / 小写 / 带参数）", () => {
  assert.equal(classifyRedisCommand("FLUSHALL"), "danger");
  assert.equal(classifyRedisCommand("flushall ASYNC"), "danger");
  assert.equal(classifyRedisCommand("  FLUSHDB  "), "danger");
  for (const cmd of [
    "SWAPDB", "CONFIG", "SHUTDOWN", "DEBUG", "SCRIPT", "EVAL", "EVALSHA", "FCALL", "FCALL_RO",
    "FUNCTION", "CLIENT", "MIGRATE", "REPLICAOF", "SLAVEOF", "ACL", "MODULE",
  ]) {
    assert.equal(classifyRedisCommand(cmd + " x"), "danger", cmd);
  }
});

test("Redis：普通命令 → write（本票不细分读写）", () => {
  assert.equal(classifyRedisCommand("GET foo"), "write");
  assert.equal(classifyRedisCommand("set k v"), "write");
});

test("Redis：空串 / 纯空白 → 不判 danger", () => {
  assert.equal(classifyRedisCommand(""), "write");
  assert.equal(classifyRedisCommand("   "), "write");
});

// ── SQL 危险判定 ──────────────────────────────────────────────────

test("SQL：DROP / TRUNCATE / ALTER → danger", () => {
  assert.equal(classifySql("DROP TABLE users"), "danger");
  assert.equal(classifySql("truncate table users"), "danger");
  assert.equal(classifySql("ALTER TABLE users ADD COLUMN x INT"), "danger");
});

test("SQL：无 WHERE 的 DELETE / UPDATE → danger", () => {
  assert.equal(classifySql("DELETE FROM users"), "danger");
  assert.equal(classifySql("UPDATE users SET a = 1"), "danger");
});

test("SQL：带 WHERE 的 UPDATE / DELETE → write，不判 danger", () => {
  assert.equal(classifySql("UPDATE users SET a = 1 WHERE id = 5"), "write");
  assert.equal(classifySql("delete from users where id=5"), "write");
});

test("SQL：WHERE 出现在字面量里也算有 —— 本票只找全文字，不做解析", () => {
  // 这是刻意的：判定器不算完整 WHERE 归属，宁可承认「有」而少问一句
  // 也避免「有 WHERE 却判成无」吗？—— 反过来。见实现注释：
  // 判 danger 的代价是多问一次，判 write 的代价是漏问。所以这里**确实**
  // 只看全文有没有 WHERE，字面量里出现也算。
  assert.equal(classifySql("UPDATE t SET note = 'where'"), "write");
});

test("SQL：前导注释被跳过（-- 与 /* */）", () => {
  assert.equal(classifySql("-- drop everything\nDROP TABLE users"), "danger");
  assert.equal(classifySql("/* cleanup */ UPDATE users SET a = 1"), "danger");
});

test("SQL：词边界 —— DELETED 不算 DELETE", () => {
  assert.equal(classifySql("SELECT * FROM deleted_users"), "read");
  assert.equal(classifySql("UPDATE deleted SET a = 1"), "danger"); // 真正无 WHERE 的 UPDATE
});

test("SQL：读类关键字 → read", () => {
  for (const sql of [
    "SELECT 1",
    "SHOW TABLES",
    "EXPLAIN SELECT 1",
    "DESC users",
    "DESCRIBE users",
    "WITH x AS (SELECT 1) SELECT * FROM x",
  ]) {
    assert.equal(classifySql(sql), "read", sql);
  }
});

test("SQL：大小写混合的 update 无 WHERE → danger", () => {
  assert.equal(classifySql("UpDaTe users Set a=1"), "danger");
});

test("SQL：普通写（INSERT / 带 WHERE 的 UPDATE）→ write，不被新增名单吓成 danger", () => {
  assert.equal(classifySql("INSERT INTO t VALUES (1)"), "write");
  assert.equal(classifySql("UPDATE t SET n = 2 WHERE id = 1"), "write");
  assert.equal(classifySql("MERGE INTO t USING s ON t.id=s.id WHEN MATCHED THEN UPDATE SET n=1"), "write");
});

// ── 提权 / 服务控制语句：此前兜底 write，AI 能无审批执行（0.9.0 code review）──
test("SQL：提权与服务控制语句 → danger（GRANT / CREATE USER / SET GLOBAL / LOAD DATA / KILL）", () => {
  for (const sql of [
    "GRANT ALL PRIVILEGES ON *.* TO 'u'@'%'",
    "GRANT SELECT ON db.* TO u",
    "REVOKE ALL ON *.* FROM u",
    "CREATE USER 'evil'@'%' IDENTIFIED BY 'x'",
    "SET GLOBAL max_connections = 100000",
    "SET @x = 1",
    "LOAD DATA INFILE '/etc/passwd' INTO TABLE t",
    "KILL 123",
    "RENAME TABLE a TO b",
    "PURGE BINARY LOGS BEFORE NOW()",
    "INSTALL PLUGIN x SONAME 'x.so'",
    "SHUTDOWN",
    "FLUSH PRIVILEGES",
    "LOCK TABLES t WRITE",
    "HANDLER t OPEN",
    "CALL proc()",
    "EXECUTE stmt",
    "PREPARE stmt FROM 'DROP TABLE t'",
    "DEALLOCATE PREPARE stmt",
    "ANALYZE TABLE t",
    "OPTIMIZE TABLE t",
    "REPAIR TABLE t",
    "CHECK TABLE t",
    "CHECKSUM TABLE t",
    "RESET MASTER",
    "UNINSTALL PLUGIN x",
    "UNLOCK TABLES",
  ]) {
    assert.equal(classifySql(sql), "danger", sql);
  }
  // 大小写 / 前导注释不绕过
  assert.equal(classifySql("  grant all on *.* to u"), "danger");
  assert.equal(classifySql("-- promote\nGRANT ALL ON *.* TO u"), "danger");
});

test("SQL：空串 / 纯注释 → danger（解析拿不准按 danger，fail closed）", () => {
  assert.equal(classifySql(""), "danger");
  assert.equal(classifySql("   \n\t "), "danger");
  assert.equal(classifySql(null), "danger");
  assert.equal(classifySql("-- only a comment"), "danger");
  assert.equal(classifySql("/* nothing */"), "danger");
  assert.equal(classifySql("-- a\n/* b */\n"), "danger");
});

// ── 批量取最严重 ──────────────────────────────────────────────────

test("classifyBatch：任一条 danger → danger", () => {
  assert.equal(classifyBatch(["SELECT 1", "DROP TABLE t", "UPDATE t SET a=1 WHERE id=1"]), "danger");
});

test("classifyBatch：无 danger 有 write → write", () => {
  assert.equal(classifyBatch(["SELECT 1", "INSERT INTO t VALUES (1)"]), "write");
});

test("classifyBatch：全读 → read", () => {
  assert.equal(classifyBatch(["SELECT 1", "SHOW TABLES"]), "read");
});

test("classifyBatch：空数组 → read（没有可执行的东西）", () => {
  assert.equal(classifyBatch([]), "read");
});

// ── 审批状态机 ────────────────────────────────────────────────────

/** 假时钟：可推进、不被真实定时器拖慢 */
function fakeClock(start = 1000) {
  let t = start;
  const c = {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
  return c;
}

/** 每个测试独立的队列，注入 idGen 让断言可预测 */
function makeQueue(clock, extra = {}) {
  let n = 0;
  return createApprovalQueue({ now: clock.now, idGen: () => `a${++n}`, ...extra });
}

const req = {
  tool: "dbx_query",
  connectionId: "c1",
  connectionName: "本地库",
  database: "shop",
  detail: "DROP TABLE users",
};

test("审批：allow_once → resolve {ok:true} 并移除", async () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  const wait = q.request(req);
  const [item] = q.listPending();
  assert.equal(item.id, "a1");
  assert.equal(item.tool, "dbx_query");
  assert.equal(item.connectionName, "本地库");
  assert.equal(item.detail, "DROP TABLE users");
  assert.equal(item.expiresAt, clock.now() + 45000);

  const r = q.resolve("a1", "allow_once");
  assert.deepEqual(r, { ok: true, applyAllow: undefined });
  assert.deepEqual(await wait, { ok: true });
  assert.equal(q.listPending().length, 0);
});

test("审批：allow_always → {ok:true, applyAllow:{connectionId,tier}}", async () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  const wait = q.request(req);
  const r = q.resolve("a1", "allow_always", "danger");
  assert.deepEqual(r, { ok: true, applyAllow: { connectionId: "c1", tier: "danger" } });
  assert.deepEqual(await wait, { ok: true });
  assert.equal(q.listPending().length, 0);
});

// 审批端点靠 listPending() 里的 tier 决定「总是允许」写哪一档。
// 曾经 request() 把 tier 丢掉了，端点只能按 danger 兜底 —— 用户批准的是
// write 档的 UPDATE，却把 danger 档放开（等于顺带放行 DROP/FLUSHALL）。
test("审批：tier 随项保存并出现在 listPending（缺省 danger）", async () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  q.request({ ...req, tier: "write" });
  q.request({ ...req, detail: "DROP TABLE orders" });
  const items = q.listPending();
  assert.equal(items[0].tier, "write");
  assert.equal(items[1].tier, "danger");
});

test("审批：deny → {ok:false, code:AI_APPROVAL_DENIED}", async () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  const wait = q.request(req);
  q.resolve("a1", "deny");
  assert.deepEqual(await wait, { ok: false, code: "AI_APPROVAL_DENIED" });
  assert.equal(q.listPending().length, 0);
});

test("审批：超时（假时钟推进）→ AI_APPROVAL_TIMEOUT 并移出 listPending", async () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  const wait = q.request(req);
  clock.advance(45001);
  q.expire();
  assert.deepEqual(await wait, { ok: false, code: "AI_APPROVAL_TIMEOUT" });
  assert.equal(q.listPending().length, 0);
});

test("审批：listPending 自己也会顺带清掉超时项", async () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  const wait = q.request(req);
  clock.advance(45000); // 恰好等于 expiresAt 不算过期
  assert.equal(q.listPending().length, 1);
  clock.advance(1);
  assert.equal(q.listPending().length, 0);
  assert.deepEqual(await wait, { ok: false, code: "AI_APPROVAL_TIMEOUT" });
});

test("审批：去重 —— 同连接/工具/规范化 detail 在窗口内复用同一 promise", async () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  const w1 = q.request(req);
  const w2 = q.request({ ...req, detail: "  DROP   TABLE users " }); // 压缩空白后相同
  assert.equal(w1, w2, "应复用同一个 promise");
  assert.equal(q.listPending().length, 1);
  q.resolve("a1", "allow_once");
  assert.deepEqual(await w1, { ok: true });
});

test("审批：去重 —— detail 不同 / 连接不同 → 不同项", async () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  q.request(req);
  q.request({ ...req, detail: "DROP TABLE orders" });
  q.request({ ...req, connectionId: "c2" });
  assert.equal(q.listPending().length, 3);
});

test("审批：去重窗口过后再请求 → 新项", () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  q.request(req);
  clock.advance(300001);
  q.request(req);
  // 第一项此时已过期并被清掉，剩新来的那一项
  assert.equal(q.listPending().length, 1);
  assert.equal(q.listPending()[0].id, "a2");
});

test("审批：resetAll → 全部按拒绝收尾", async () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  const w1 = q.request(req);
  const w2 = q.request({ ...req, detail: "TRUNCATE t" });
  q.resetAll();
  assert.deepEqual(await w1, { ok: false, code: "AI_APPROVAL_DENIED" });
  assert.deepEqual(await w2, { ok: false, code: "AI_APPROVAL_DENIED" });
  assert.equal(q.listPending().length, 0);
});

test("审批：resolve 未知 id → 返回 null，不影响其他项", () => {
  const clock = fakeClock();
  const q = makeQueue(clock);
  q.request(req);
  assert.equal(q.resolve("nope", "allow_once"), null);
  assert.equal(q.listPending().length, 1);
});

test("审批：自定义超时生效", async () => {
  const clock = fakeClock();
  const q = makeQueue(clock, { timeoutMs: 1000 });
  const wait = q.request(req);
  assert.equal(q.listPending()[0].expiresAt, clock.now() + 1000);
  clock.advance(1001);
  q.expire();
  assert.deepEqual(await wait, { ok: false, code: "AI_APPROVAL_TIMEOUT" });
});
