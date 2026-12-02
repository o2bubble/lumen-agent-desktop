// ── server.cjs 的结构浏览端点契约测试（ticket 02）──
//
// 三个面板端点：/api/objects、/api/table-detail、/api/object-source。
// 跑真实的 server.cjs + 真实内嵌引擎 + 临时 SQLite 库 —— 测的是「面板调用接口
// 能得到什么」，不碰内部实现。
//
// 夹具刻意让三条容易写错的性质都**能变红**：
//   · 复合主键 (a, b)        —— 两列都要标 pk，不能只标第一列
//   · 复合唯一索引 (x, y)    —— 整组唯一；单独的 x 不唯一（列级 unique 不能冒出来）
//   · 复合外键 (p, q) → t(a, b) —— 一个约束名、两列，按 ordinal 成组
// 另有：单列唯一索引（列级 unique 只能来自它）、视图、触发器、默认值/可空。
//
// 运行: cd packages/plugins/dbx && DBX_DATA_DIR=$(mktemp -d) node --test server.structure.test.cjs
//
// ⚠️ DBX_DATA_DIR 必须指向临时目录（见 test-helpers 的说明）。

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { makeDbFile, startServer, request, addSqliteSource } = require("./test-helpers.cjs");

// 建表语句（存下来做「逐字一致」的期望值 —— 期望来自 sqlite_master，不是重算）
const T_DDL = [
  "CREATE TABLE t (",
  "  a TEXT NOT NULL,",
  "  b TEXT NOT NULL,",
  "  v TEXT,",
  "  q INTEGER NOT NULL DEFAULT 7,",
  "  PRIMARY KEY (a, b)",
  ")",
].join("\n");

const DETAIL_DDL = [
  "CREATE TABLE detail (",
  "  id INTEGER PRIMARY KEY,",
  "  x TEXT NOT NULL,",
  "  y TEXT NOT NULL,",
  "  p TEXT NOT NULL,",
  "  q TEXT NOT NULL,",
  "  email TEXT UNIQUE,",
  "  FOREIGN KEY (p, q) REFERENCES t(a, b)",
  ")",
].join("\n");

const VIEW_DDL = "CREATE VIEW v_detail AS SELECT id, x FROM detail";

const TRIGGER_DDL =
  "CREATE TRIGGER trg_detail_ai AFTER INSERT ON detail BEGIN " +
  "UPDATE t SET v = 'x' WHERE a = NEW.p AND b = NEW.q; END";

function setup(db) {
  db.exec(T_DDL);
  db.exec(DETAIL_DDL);
  db.exec("CREATE UNIQUE INDEX ux_detail_xy ON detail(x, y)");
  db.exec(VIEW_DDL);
  db.exec(TRIGGER_DDL);
}

// ── 进程内 handle：给「查询通道失败」造出可控的故障 ──────────────────
//
// 真进程的引擎没法让它「只让触发器那条 SQL 失败」，所以在进程内把**查询工具**
// 换成会抛的实现（server.er.test.cjs 的 DBX_NO_LISTEN 入口就是给这种注入用的）。
// 只替换 `dbx_query_panel`（触发器组走的通道），表组/例程组仍走真引擎 ——
// 「三组各走各的取数」因此被真实验证，而不是只看代码长相。
// ⚠️ 进程内实例与子进程必须**共用同一个数据目录** —— 连接是子进程建的，而进程内
// 实例按 require 时的 DBX_DATA_DIR 去找。两处不一致时进程内那条路会报「找不到
// 连接」，降级用例测的就成了"连不上"而不是"组级降级"（实际踩过）。
const os = require("node:os");
const path = require("node:path");
const SHARED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "dbx-structure-data-"));
process.env.DBX_DATA_DIR = SHARED_DATA_DIR;
process.env.DBX_NO_LISTEN = "1";
const inProc = require("./server.cjs");

/** 对进程内 server 发一个 POST，返回 json。 */
function post(pathname, body) {
  return new Promise((resolve, reject) => {
    const req = new (require("node:stream").Readable)({
      read() {
        this.push(body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8"));
        this.push(null);
      },
    });
    req.method = "POST";
    req.url = pathname;
    req.headers = { "content-type": "application/json" };
    let status = 200;
    const res = {
      writeHead(code) { status = code; },
      setHeader() {},
      getHeader() { return undefined; },
      end(s) {
        const text = Buffer.isBuffer(s) ? s.toString("utf8") : String(s ?? "");
        let parsed;
        try { parsed = JSON.parse(text); } catch { parsed = { __text: text }; }
        resolve({ status, body: parsed });
      },
    };
    inProc.handle(req, res).catch(reject);
  });
}

/** 把查询工具换成「抛错」，并把例程工具打桩 —— 跑完 fn 后恢复。 */
async function withFailingQueries(fn) {
  const savedQ = inProc.TOOLS.dbx_query_panel;
  // 让它**抛**：erQueryChannel 的 catch 把异常消息原样当 error 传出去，与真实
  // 引擎失败（callToolRaw 遇 isError 会抛）同一条路径。早先写成返回 ok:false，
  // 会被通道判成「没有结果集」，注入的原因就丢了。
  inProc.TOOLS.dbx_query_panel = async () => {
    throw new Error("查询失败（测试注入）");
  };
  // 进程内的连接列表是空的（引擎只在子进程里登记了连接），例程那组会先撞
  // 「找不到连接」—— 把引擎调用整个打桩掉，只验证「组之间互不影响」。
  const savedCall = inProc.dbx.callTool;
  // ⚠️ 必须**透传 args**：早先只转 name，等于让所有引擎调用丢参数，
  // 表组因此报 CONNECTION_NOT_FOUND —— 降级用例就变成测「参数没传」了。
  inProc.dbx.callTool = async (name, args) =>
    name === "dbx_list_routines" ? "" : savedCall.call(inProc.dbx, name, args);
  try {
    return await fn();
  } finally {
    inProc.TOOLS.dbx_query_panel = savedQ;
    inProc.dbx.callTool = savedCall;
  }
}

describe("结构浏览端点（真 server + 临时 SQLite）", () => {
  let server;
  let fixture;
  let connectionId;

  before(async () => {
    fixture = makeDbFile("structure", setup);
    // 与进程内实例同一个数据目录（见文件顶部 SHARED_DATA_DIR 的注释）
    server = await startServer(SHARED_DATA_DIR);
    connectionId = await addSqliteSource(server.port, "structure", fixture.dbPath);
  });

  after(() => {
    server?.child?.kill();
    // 进程内实例的引擎子进程必须显式停掉：它是本进程的子进程，不 kill 会让
    // node --test 在用例全绿后仍然不退出（实测挂到超时）。
    try { inProc.dbx.stop(); } catch {}
    try {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    } catch {}
    try {
      fs.rmSync(SHARED_DATA_DIR, { recursive: true, force: true });
    } catch {}
  });

  // ── /api/objects ─────────────────────────────────────────────────

  describe("/api/objects：三组独立取数、独立降级", () => {
    test("表与视图分组正确：t / detail 是表，v_detail 是视图（与 sqlite_master 一致）", async () => {
      const r = await request(server.port, "POST", "/api/objects", { connectionId });
      assert.equal(r.ok, true, r.error);
      const g = r.groups;
      assert.ok(g, "应有 groups");
      assert.equal(g.tables.ok, true, JSON.stringify(g.tables));
      const byName = Object.fromEntries(g.tables.items.map((o) => [o.name, o.kind]));
      assert.equal(byName.t, "table");
      assert.equal(byName.detail, "table");
      assert.equal(byName.v_detail, "view", "视图必须被认出来（旧解析器会剥掉类型后缀）");
      // 直接对照 sqlite_master：接口给的分类与库里的 type 一一对应
      const raw = new DatabaseSync(fixture.dbPath, { readOnly: true });
      try {
        const rows = raw
          .prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'")
          .all();
        for (const { name, type } of rows) {
          assert.equal(byName[name], type === "view" ? "view" : "table", `${name} 的分类`);
        }
        assert.equal(Object.keys(byName).length, rows.length, "不能多也不能少");
      } finally {
        raw.close();
      }
    });

    test("SQLite 的例程组是**说明**不是错误：ok:true、items 空、带 note", async () => {
      const r = await request(server.port, "POST", "/api/objects", { connectionId });
      const g = r.groups.routines;
      assert.equal(g.ok, true, "例程空是正常情况，不是失败");
      assert.deepEqual(g.items, []);
      assert.match(g.note || "", /SQLite/, "要说明是 SQLite 不支持，界面才好显示成灰色说明");
      assert.equal(g.error, undefined, "不能带 error —— 否则界面会画红字");
    });

    test("触发器组能列出刚建的触发器，并带上所属表", async () => {
      const r = await request(server.port, "POST", "/api/objects", { connectionId });
      const g = r.groups.triggers;
      assert.equal(g.ok, true, JSON.stringify(g));
      const hit = g.items.find((o) => o.name === "trg_detail_ai");
      assert.ok(hit, `触发器列表里应有 trg_detail_ai，实得 ${JSON.stringify(g.items)}`);
      // 所属表字段（不同方言叫法不同，接口统一成 table）
      assert.equal(hit.table, "detail");
      assert.equal(hit.kind, "trigger");
    });

    test("降级：触发器查询真的报错 → 触发器组 ok:false+原因，表组/例程组照常", async () => {
      // SQLite 的引擎**完全不理库名**（实测：给不存在的库名，dbx_list_tables 照样
      // 返回 `- t`），所以「不存在的库」在这条链路上不是故障源。要制造「只有一组
      // 失败」，只能在进程内把**引擎查询**换成一个报错实现 —— 表组与例程组走的是
      // 引擎工具（不动），触发器组走查询通道（会抛）。这恰好验证了降级的核心：
      // 三个组各走各的取数，只有自己那组失败才 ok:false。
      await withFailingQueries(async () => {
        const bad = await post("/api/objects", { connectionId });
        assert.equal(bad.status, 200);
        assert.equal(bad.body.ok, true, "整请求仍 ok —— 组级失败在组里报告：" + JSON.stringify(bad.body).slice(0, 300));
        const g = bad.body.groups;
        for (const k of ["tables", "routines", "triggers"]) {
          assert.ok(g[k] && Array.isArray(g[k].items), `${k} 组必须存在且 items 是数组`);
        }
        assert.equal(g.triggers.ok, false, "触发器组应失败");
        assert.match(g.triggers.error || "", /查询失败/, "失败要带原因");
        assert.deepEqual(g.triggers.items, []);
        assert.equal(g.tables.ok, true, "表组不受影响");
        assert.equal(g.tables.items.length >= 3, true, "表组照常有数据");
        assert.equal(g.routines.ok, true, "例程组不受影响");
      });
    });

  });

  // ── /api/table-detail ────────────────────────────────────────────

  describe("/api/table-detail：单表结构（列/索引/外键）", () => {
    test("detail 表的列：名字/类型/可空/主键/默认值 与建表语句逐项一致", async () => {
      const r = await request(server.port, "POST", "/api/table-detail", {
        connectionId,
        table: "detail",
      });
      assert.equal(r.ok, true, r.error);
      const d = r.detail;
      assert.deepEqual(
        d.columns.map((c) => c.name),
        ["id", "x", "y", "p", "q", "email"],
        "列序必须与建表语句一致",
      );
      const by = Object.fromEntries(d.columns.map((c) => [c.name, c]));
      assert.equal(by.id.pk, true, "INTEGER PRIMARY KEY 是主键");
      assert.equal(by.id.nullable, false);
      assert.equal(by.x.nullable, false, "NOT NULL");
      assert.equal(by.p.nullable, false);
      assert.equal(by.email.pk, false);
      assert.equal(by.email.nullable, true, "没写 NOT NULL → 可空");
      assert.equal(by.id.type, "INTEGER");
      assert.equal(by.x.type, "TEXT");
      // 单列唯一索引（email UNIQUE）→ 该列 unique
      // unique 只在为真时出现（视图模型里「缺省 = 不唯一」）—— 断言严格为 true
      assert.equal(by.email.unique, true, "单列唯一索引应让列变唯一");
      assert.notEqual(by.x.unique, true, "复合唯一 (x,y) 不能让 x 变唯一");
      assert.notEqual(by.y.unique, true, "复合唯一 (x,y) 不能让 y 变唯一");
    });

    test("detail 表的索引：复合唯一 (x,y) 是一组且 unique；单列唯一 email 单独一条", async () => {
      const r = await request(server.port, "POST", "/api/table-detail", {
        connectionId,
        table: "detail",
      });
      assert.equal(r.ok, true, r.error);
      const idx = Object.fromEntries(r.detail.indexes.map((i) => [i.name, i]));
      const ux = idx.ux_detail_xy;
      assert.ok(ux, `索引里应有 ux_detail_xy，实得 ${Object.keys(idx)}`);
      assert.deepEqual(ux.columns, ["x", "y"], "复合索引的列按 seq 排");
      assert.equal(ux.unique, true);
      // email 的单列唯一索引：sqlite 自动命名 sqlite_autoindex_detail_N
      const single = Object.values(idx).find((i) => i.unique && i.columns.length === 1 && i.columns[0] === "email");
      assert.ok(single, `应有 email 的单列唯一索引，实得 ${JSON.stringify(Object.values(idx))}`);
      // 只有本表的索引 —— 不能混进别的表
      assert.ok(!Object.keys(idx).some((n) => /^ux_t/.test(n)));
    });

    test("detail 表的复合外键：一个约束、两列，按 ordinal 成组且指向 t(a,b)", async () => {
      const r = await request(server.port, "POST", "/api/table-detail", {
        connectionId,
        table: "detail",
      });
      assert.equal(r.ok, true, r.error);
      const fks = r.detail.foreignKeys;
      assert.equal(fks.length, 1, `复合外键必须是一个约束，不能拆成两条假外键：${JSON.stringify(fks)}`);
      const f = fks[0];
      assert.deepEqual(f.columns, ["p", "q"]);
      assert.deepEqual(f.refColumns, ["a", "b"]);
      assert.equal(f.refTable, "t");
      assert.equal(f.column, undefined, "复合外键不给扁平的 column（那是单列的字段）");
    });

    test("t 表的复合主键：a 与 b **都**标 pk；q 有默认值；索引里是整组唯一的 (a,b)", async () => {
      const r = await request(server.port, "POST", "/api/table-detail", {
        connectionId,
        table: "t",
      });
      assert.equal(r.ok, true, r.error);
      const by = Object.fromEntries(r.detail.columns.map((c) => [c.name, c]));
      assert.equal(by.a.pk, true, "复合主键的第一列");
      assert.equal(by.b.pk, true, "复合主键的第二列也必须标 pk");
      assert.equal(by.v.pk, false);
      assert.equal(by.v.nullable, true);
      assert.equal(by.q.nullable, false);
      assert.equal(String(by.q.default), "7", "默认值");
      assert.equal(by.v.default, null, "没有默认值");
      // 复合主键 (a,b) 在 SQLite 里是 sqlite_autoindex_t_1 —— 索引列表里会作为
      // 整组唯一索引出现（两列一起唯一）。断言它的**形状**，不指望它是空的。
      assert.equal(r.detail.indexes.length, 1, JSON.stringify(r.detail.indexes));
      assert.deepEqual(r.detail.indexes[0].columns, ["a", "b"]);
      assert.equal(r.detail.indexes[0].unique, true);
      assert.deepEqual(r.detail.foreignKeys, [], "t 没有外键");
    });

    test("失败时不返回半份结构：不存在的表 → ok:false + 原因，没有 detail", async () => {
      // 过滤器写错（或表刚被删）时，三条 SQL 有的空有的失败 —— 绝不能回半份。
      // 表不存在时 SQLite 的 pragma 函数**抛错**（no such table），这是最真实的失败路径。
      const r = await request(server.port, "POST", "/api/table-detail", {
        connectionId,
        table: "no_such_table",
      });
      assert.equal(r.ok, false, `不存在的表不能回 ok:true：${JSON.stringify(r).slice(0, 300)}`);
      assert.ok(r.error && r.error.length > 0, "失败要带原因");
      assert.equal(r.detail, undefined, "失败时不能返回 detail —— 半份结构会让人以为表没有索引/外键");
    });

    test("缺表名 → ok:false，不抛未捕获异常", async () => {
      const r = await request(server.port, "POST", "/api/table-detail", { connectionId });
      assert.equal(r.ok, false);
      assert.ok(r.error);
    });
  });

  // ── /api/object-source ──────────────────────────────────────────

  describe("/api/object-source：DDL 与源码", () => {
    // 面板的 client.ts 有三条成功形状：顶层 result / 顶层 text / 原样返回。
    // 顶层 text 的语义是「整个载荷就是这段字符串」—— 所以源码必须走 result，
    // 否则弹窗拿到 string、读 .text 得到 undefined（用户实测踩过）。
    test("信封：源码包在 result 里，顶层不能有 text（防面板解包错位）", async () => {
      const r = await request(server.port, "POST", "/api/object-source", {
        connectionId,
        kind: "table",
        name: "detail",
      });
      assert.equal(r.ok, true, r.error);
      assert.ok(r.result && typeof r.result === "object", "应返回 result 对象");
      assert.equal(typeof r.result.text, "string");
      assert.equal("text" in r, false, "顶层不能出现 text —— client.ts 会把它当成整个载荷");
    });

    test("表：返回的 DDL 与 sqlite_master.sql **逐字相同**", async () => {
      const r = await request(server.port, "POST", "/api/object-source", {
        connectionId,
        kind: "table",
        name: "detail",
      });
      assert.equal(r.ok, true, r.error);
      const raw = new DatabaseSync(fixture.dbPath, { readOnly: true });
      let stored;
      try {
        stored = raw.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='detail'").get().sql;
      } finally {
        raw.close();
      }
      assert.equal(r.result.text, stored);
      assert.equal(r.result.language, "sql");
    });

    test("视图：返回它的定义（sqlite_master 里 type='view' 的 sql）", async () => {
      const r = await request(server.port, "POST", "/api/object-source", {
        connectionId,
        kind: "view",
        name: "v_detail",
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.result.text, VIEW_DDL);
    });

    test("触发器：返回它的定义", async () => {
      const r = await request(server.port, "POST", "/api/object-source", {
        connectionId,
        kind: "trigger",
        name: "trg_detail_ai",
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.result.text, TRIGGER_DDL);
    });

    test("找不到对象 / 非法 kind → ok:false + 原因", async () => {
      const miss = await request(server.port, "POST", "/api/object-source", {
        connectionId,
        kind: "table",
        name: "no_such_object",
      });
      assert.equal(miss.ok, false);
      assert.ok(miss.error);
      const bad = await request(server.port, "POST", "/api/object-source", {
        connectionId,
        kind: "banana",
        name: "x",
      });
      assert.equal(bad.ok, false, "非法 kind 不能悄悄返回空");
      assert.ok(bad.error);
    });

    test("SQLite 的例程：说明不支持（ok:false + 原因，不含空字符串冒充源码）", async () => {
      const r = await request(server.port, "POST", "/api/object-source", {
        connectionId,
        kind: "routine",
        name: "p_x",
        objectType: "PROCEDURE",
      });
      assert.equal(r.ok, false);
      assert.match(r.error || "", /SQLite/);
    });
  });
});
