// ── server.cjs 的变更契约测试（ticket 05）──
//
// 跑真实 server.cjs + 真实引擎 + 临时 SQLite 库，只经 HTTP 断言：
//
//   · 表结构端点：主键由引擎给出；无主键表不可编辑且给出可读原因；二进制列只读
//   · 变更预览：返回 SQL 不执行；与提交「实际执行」的是同一段文本
//   · 变更提交：整体事务，中途失败前一条回滚；原始 SQL 字段不被接受
//   · 安全边界：主键缺失 / 条数超限 → 拒绝且一条都没执行
//
// 运行: cd packages/plugins/dbx && node --test server.mutate.test.cjs

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  makeDbFile,
  startServer,
  request,
  addSqliteSource,
} = require("./server.test-helpers.cjs");

/** 直接读库的当前内容 —— 断言「有没有落库」只看库里真实的数据。 */
function readTable(dbPath, sql) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

describe("server.cjs 变更契约（ticket 05）", () => {
  let server;
  let fixture;
  let connectionId;
  let mcpOverride = null;   // 测试临时接管引擎调用

  before(async () => {
    fixture = makeDbFile("mutate", (db) => {
      db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT, n INTEGER)");
      const ins = db.prepare("INSERT INTO t(id,name,n) VALUES (?,?,?)");
      ins.run(1, "one", 10);
      ins.run(2, "two", 20);
      ins.run(3, "three", 30);
      // 无主键表
      db.exec("CREATE TABLE nopk(a TEXT, b INTEGER)");
      db.exec("INSERT INTO nopk VALUES('x', 1)");
      // 含二进制列 + 主键的表：整表可编辑，但 blob 列只读
      db.exec("CREATE TABLE withblob(id INTEGER PRIMARY KEY, payload BLOB, label TEXT)");
      db.exec("INSERT INTO withblob(id,payload,label) VALUES(1, x'00ff', 'p')");
    });
    server = await startServer(fixture.dir);
    connectionId = await addSqliteSource(server.port, "fixture", fixture.dbPath);
  });

  after(() => {
    server?.child.kill();
    try {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    } catch {}
  });

  // 每个用例从同一份数据出发（事务回滚失败时下一个用例也能暴露，不会被上一例污染掩盖）
  beforeEach(() => {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(fixture.dbPath);
    try {
      db.exec("UPDATE t SET name = CASE id WHEN 1 THEN 'one' WHEN 2 THEN 'two' WHEN 3 THEN 'three' END, n = id * 10");
    } finally {
      db.close();
    }
  });

  // ── /api/table-schema ─────────────────────────────────────────—

  describe("POST /api/table-schema", () => {
    test("有主键表：返回主键列名，editable 为 true", async () => {
      const r = await request(server.port, "POST", "/api/table-schema", {
        connectionId,
        table: "t",
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.schema.editable, true);
      assert.deepEqual(r.schema.pk, ["id"]);
      assert.ok(Array.isArray(r.schema.columns) && r.schema.columns.length === 3);
      const idCol = r.schema.columns.find((c) => c.name === "id");
      assert.equal(idCol.key, "PRI");
      assert.equal(idCol.type, "INTEGER");
      const nameCol = r.schema.columns.find((c) => c.name === "name");
      assert.equal(nameCol.key, "");
    });

    test("无主键表：editable 为 false，reason 能说明为什么", async () => {
      const r = await request(server.port, "POST", "/api/table-schema", {
        connectionId,
        table: "nopk",
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.schema.editable, false);
      assert.deepEqual(r.schema.pk, []);
      assert.ok(
        typeof r.schema.reason === "string" && /主键/.test(r.schema.reason),
        `reason 应说明缺少主键，实得：${JSON.stringify(r.schema.reason)}`,
      );
    });

    test("二进制列在列级标为不可编辑，但不影响整表可编辑", async () => {
      const r = await request(server.port, "POST", "/api/table-schema", {
        connectionId,
        table: "withblob",
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.schema.editable, true, "有主键的表整表可编辑");
      const blob = r.schema.columns.find((c) => c.name === "payload");
      assert.equal(blob.editable, false, "BLOB 列应只读");
      const label = r.schema.columns.find((c) => c.name === "label");
      assert.equal(label.editable, true, "TEXT 列可编辑");
    });
  });

  // ── /api/mutate/preview 与 /api/mutate ────────────────────────

  describe("变更预览与提交", () => {
    const changes = [
      { kind: "update", pk: { id: 1 }, set: { name: "ONE" } },
      { kind: "update", pk: { id: 2 }, set: { n: 99 } },
    ];

    test("预览返回 SQL 但不执行", async () => {
      const before = readTable(fixture.dbPath, "SELECT id,name,n FROM t ORDER BY id");
      const r = await request(server.port, "POST", "/api/mutate/preview", {
        connectionId,
        table: "t",
        changes,
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.preview.statements.length, 2);
      assert.equal(r.preview.sql, r.preview.statements.join("\n"), "sql 是各语句按行拼接");
      assert.deepEqual(r.preview.statements, [
        `UPDATE "t" SET "name" = 'ONE' WHERE "id" = 1;`,
        `UPDATE "t" SET "n" = 99 WHERE "id" = 2;`,
      ]);
      const after = readTable(fixture.dbPath, "SELECT id,name,n FROM t ORDER BY id");
      assert.deepEqual(after, before, "预览不能改库");
    });

    test("提交：引擎执行的正是预览返回的同一段文本", async () => {
      const preview = await request(server.port, "POST", "/api/mutate/preview", {
        connectionId, table: "t", changes,
      });
      assert.equal(preview.ok, true, preview.error);
      const expected = preview.preview.sql;

      // 只放行「点击执行」请求：AI 通道与其它面板请求一律拒掉，
      // 因此响应的「行数」只可能由这次变更产生 —— 响应里的语句列表
      // 就是引擎实际执行的那段文本。
      mcpOverride = (tool, args) => {
        if (tool === "dbx_query_batch") return { ok: true, text: expected };
        return { ok: false, error: `测试期间意外调用 ${tool}` };
      };
      let r;
      try {
        r = await request(server.port, "POST", "/api/mutate", { connectionId, table: "t", changes });
      } finally {
        mcpOverride = null;
      }
      assert.equal(r.ok, true, r.error);
      assert.equal(r.result.affectedRows, 2, "引擎执行的就是这段文本 → 两行受影响");
      assert.deepEqual(r.result.statements, preview.preview.statements);

      const rows = readTable(fixture.dbPath, "SELECT id,name,n FROM t ORDER BY id");
      assert.deepEqual(rows.map((x) => [x.id, x.name, x.n]), [[1, "ONE", 10], [2, "two", 99], [3, "three", 30]]);
    });

    test("提交中途失败：前一条也回滚（整体事务）", async () => {
      // 第二条把 id 改成 2 —— 与已存在的行冲突，主键约束 violation。
      // 这个失败只有**库里执行时**才会发生（生成阶段看不出来），所以它检验的
      // 正是「整批在一个事务里」：若第一条没被回滚，库里会留下 "SHOULD_ROLLBACK"。
      const r = await request(server.port, "POST", "/api/mutate", {
        connectionId,
        table: "t",
        changes: [
          { kind: "update", pk: { id: 1 }, set: { name: "SHOULD_ROLLBACK" } },
          { kind: "update", pk: { id: 1 }, set: { id: 2 } },
        ],
      });
      assert.equal(r.ok, false, "整体失败应报错");
      assert.match(String(r.error), /constraint|UNIQUE|PRIMARY/i, `错误应来自库约束，实得：${r.error}`);
      const rows = readTable(fixture.dbPath, "SELECT id,name FROM t ORDER BY id");
      assert.deepEqual(rows.map((x) => x.name), ["one", "two", "three"], "第一条变更不该落库（回滚）");
    });

    test("忽略原始 SQL 字段：只执行结构化变更", async () => {
      const r = await request(server.port, "POST", "/api/mutate", {
        connectionId,
        table: "t",
        changes: [{ kind: "update", pk: { id: 3 }, set: { name: "THREE" } }],
        // 攻击面：若实现接受 raw SQL，这条会把全表改名
        sql: "UPDATE t SET name = 'HACKED'",
        statements: ["UPDATE t SET name = 'HACKED'"],
        rawSql: "UPDATE t SET name = 'HACKED'",
      });
      assert.equal(r.ok, true, r.error);
      const rows = readTable(fixture.dbPath, "SELECT id,name FROM t ORDER BY id");
      assert.deepEqual(rows.map((x) => x.name), ["one", "two", "THREE"], "只有结构化变更生效");
    });

    test("主键值缺失的变更被拒绝，且一条都不执行", async () => {
      const r = await request(server.port, "POST", "/api/mutate", {
        connectionId,
        table: "t",
        changes: [
          { kind: "update", pk: { id: 1 }, set: { name: "OK" } },
          { kind: "update", pk: {}, set: { name: "NO_PK" } },
        ],
      });
      assert.equal(r.ok, false);
      const rows = readTable(fixture.dbPath, "SELECT id,name FROM t ORDER BY id");
      assert.deepEqual(rows.map((x) => x.name), ["one", "two", "three"], "没有任何一条落库");
    });

    test("条数超上限被拒绝，错误里带上限，且一条都没执行", async () => {
      const many = Array.from({ length: 201 }, (_, i) => ({
        kind: "update", pk: { id: 1 }, set: { name: `v${i}` },
      }));
      const r = await request(server.port, "POST", "/api/mutate", {
        connectionId, table: "t", changes: many,
      });
      assert.equal(r.ok, false);
      assert.match(String(r.error), /200/, `错误应说明上限，实得：${r.error}`);
      const rows = readTable(fixture.dbPath, "SELECT name FROM t WHERE id = 1");
      assert.equal(rows[0].name, "one");
    });

    test("无主键表的变更被拒绝", async () => {
      const r = await request(server.port, "POST", "/api/mutate", {
        connectionId,
        table: "nopk",
        changes: [{ kind: "update", pk: { a: "x" }, set: { b: 2 } }],
      });
      assert.equal(r.ok, false);
      assert.match(String(r.error), /主键/);
    });

    test("不支持的变更类型被拒绝", async () => {
      const r = await request(server.port, "POST", "/api/mutate", {
        connectionId,
        table: "t",
        changes: [{ kind: "drop", pk: { id: 1 } }],
      });
      assert.equal(r.ok, false);
      assert.match(String(r.error), /drop/);
    });
  });
});
