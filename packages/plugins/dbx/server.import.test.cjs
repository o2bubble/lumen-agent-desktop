// ── server.cjs 的导入端点契约测试（ticket 08，spec P3 / D6）──
//
// 跑真实 server.cjs + 真实引擎 + 临时 SQLite 库，只经 HTTP 断言：
//
//   · 预览：列映射、转换后的 sampleRows、三种阻断原因（缺必填 / 转换失败 / 超 8 MB）
//   · 执行：3 行入库、affectedRows 正确、查库确认值正确
//   · 执行失败整体回滚：第 2 行违反唯一约束 → ok:false，库里一行都没进去
//   · 输入不全：缺 table / 表不存在 / 未知格式 → ok:false
//
// 运行: cd packages/plugins/dbx && node --test server.import.test.cjs

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {
  makeDbFile,
  startServer,
  request,
  addSqliteSource,
} = require("./test-helpers.cjs");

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

const EIGHT_MB = 8 * 1024 * 1024;

describe("server.cjs 导入契约（ticket 08）", () => {
  let server;
  let fixture;
  let connectionId;

  before(async () => {
    fixture = makeDbFile("import", (db) => {
      // imp：3 列，供「3 列 3 行 CSV」用例
      db.exec("CREATE TABLE imp(id INTEGER PRIMARY KEY, name TEXT, n INTEGER)");
      // req：NOT NULL 且无默认值的列 —— 文件里缺它时必须拒绝
      db.exec("CREATE TABLE req(id INTEGER PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL)");
      // 唯一约束表：用来验证「第 2 行冲突 → 整体回滚」
      db.exec("CREATE TABLE uniq(id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE)");
      db.exec("INSERT INTO uniq(id,email) VALUES (999,'taken@example.com')");
      // 带默认值的 NOT NULL 列：文件里缺它**不算**缺失（DEFAULT 兜底）
      db.exec("CREATE TABLE withdef(id INTEGER PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new')");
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

  // 每例把表清回初始状态（失败回滚不会污染，但执行用例会写进数据）
  beforeEach(() => {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(fixture.dbPath);
    try {
      db.exec("DELETE FROM imp");
      db.exec("DELETE FROM req");
      db.exec("DELETE FROM uniq WHERE id <> 999");
      db.exec("DELETE FROM withdef");
    } finally {
      db.close();
    }
  });

  /** 预览请求的快捷方式。 */
  function preview(body) {
    return request(server.port, "POST", "/api/import/preview", { connectionId, ...body });
  }

  // ── /api/import/preview ────────────────────────────────────

  describe("POST /api/import/preview", () => {
    test("3 列 3 行 CSV：mapping 全部对上、canExecute、sampleRows 是转换后的值", async () => {
      const r = await preview({
        table: "imp",
        format: "csv",
        text: "id,name,n\n1,alice,10\n2,bob,20\n3,carol,30\n",
      });
      assert.equal(r.ok, true, r.error);
      const p = r.preview;
      assert.equal(p.canExecute, true, p.blockingReason);
      assert.deepEqual(p.headers, ["id", "name", "n"]);
      assert.deepEqual(
        p.mapping.map((m) => [m.fileColumn, m.targetColumn, m.convertOk]),
        [["id", "id", true], ["name", "name", true], ["n", "n", true]],
      );
      assert.deepEqual(p.unmappedFileColumns, []);
      assert.deepEqual(p.missingRequired, []);
      assert.equal(p.totalRows, 3);
      assert.deepEqual(p.failures, []);
      // sampleRows 是**转换后**的值：n 是数字而非字符串 "10"
      assert.deepEqual(p.sampleRows, [[1, "alice", 10], [2, "bob", 20], [3, "carol", 30]]);
    });

    test("列数不齐的行：进 parseErrors 且阻断（不只藏在 blockingReason 里）", async () => {
      // 第 2 行只有 2 个字段（表头 3 个）—— 结构性问题，不是值转换失败
      const r = await preview({
        table: "imp",
        format: "csv",
        text: "id,name,n\n1,alice,10\n2,bob\n3,carol,30\n",
      });
      assert.equal(r.ok, true, r.error);
      const p = r.preview;
      assert.equal(p.canExecute, false, "列数不齐必须阻断");
      // 关键：明细要能拿到，不能只有 blockingReason 里那 3 条字符串
      assert.ok(Array.isArray(p.parseErrors), "响应要有 parseErrors 数组");
      assert.equal(p.parseErrors.length, 1);
      assert.match(p.parseErrors[0], /第 2 行/, `要带行号：${p.parseErrors[0]}`);
      // 结构性问题不混进 failures（那是「值转不了」的语义）
      assert.deepEqual(p.failures, [], "列数不齐不是值转换失败");
    });

    test("canExecute 时给前几条 INSERT 预览（规格 P3 第 3 步）", async () => {
      const r = await preview({
        table: "imp",
        format: "csv",
        text: "id,name,n\n1,alice,10\n2,bob,20\n",
      });
      assert.equal(r.ok, true, r.error);
      const p = r.preview;
      assert.equal(p.canExecute, true, p.blockingReason);
      assert.equal(typeof p.sqlPreview, "string");
      assert.match(p.sqlPreview, /INSERT INTO/i, "预览要能看到将要执行的 INSERT");
      assert.match(p.sqlPreview, /alice/, "预览里要有数据");
    });

    test("文件多一列：unmappedFileColumns 有它，仍 canExecute", async () => {
      const r = await preview({
        table: "imp",
        format: "csv",
        text: "id,name,n,extra\n1,alice,10,zzz\n",
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.preview.canExecute, true, r.preview.blockingReason);
      assert.deepEqual(r.preview.unmappedFileColumns, ["extra"]);
      const extra = r.preview.mapping.find((m) => m.fileColumn === "extra");
      assert.equal(extra.targetColumn, null, "多余列映射为 null（忽略）");
      assert.equal(extra.convertOk, true, "被忽略的列不参与转换 → 不算失败");
    });

    test("目标表有 NOT NULL 无默认值列、文件里没有 → canExecute:false + 原因", async () => {
      const r = await preview({
        table: "req",
        format: "csv",
        text: "id,name\n1,alice\n",
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.preview.canExecute, false);
      assert.deepEqual(r.preview.missingRequired, ["code"]);
      assert.match(String(r.preview.blockingReason), /code/);
    });

    test("NOT NULL 列有默认值且文件里没有 → 不算缺失，仍 canExecute", async () => {
      const r = await preview({
        table: "withdef",
        format: "csv",
        text: "id,name\n1,alice\n",
      });
      assert.equal(r.ok, true, r.error);
      assert.deepEqual(r.preview.missingRequired, []);
      assert.equal(r.preview.canExecute, true, r.preview.blockingReason);
    });

    test("某行类型转不了 → failures 带行号列名原值，canExecute:false", async () => {
      const r = await preview({
        table: "imp",
        format: "csv",
        text: "id,name,n\n1,alice,10\n2,bob,abc\n",
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.preview.canExecute, false);
      assert.equal(r.preview.failures.length, 1);
      const f = r.preview.failures[0];
      assert.equal(f.row, 2, "数据行号从 1 起，第 2 条数据");
      assert.equal(f.column, "n");
      assert.equal(f.value, "abc");
      assert.match(String(f.reason), /\S/);
    });

    test("文本超 8 MB → canExecute:false + 「请拆成多个文件」", async () => {
      // 造一个超过 8 MB 的 CSV：每行 ~200 字节，凑够 8 MB 以上
      const line = "1," + "x".repeat(190) + ",10\n";
      const rows = Math.ceil((EIGHT_MB + 1024) / line.length);
      const text = "id,name,n\n" + line.repeat(rows);
      assert.ok(Buffer.byteLength(text, "utf8") > EIGHT_MB, "测试夹具必须真超 8 MB");
      const r = await preview({ table: "imp", format: "csv", text });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.preview.canExecute, false);
      assert.match(String(r.preview.blockingReason), /拆成多个文件/);
    });

    test("JSON 数组输入也能预览，按目标类型转换", async () => {
      const r = await preview({
        table: "imp",
        format: "json",
        text: JSON.stringify([{ id: 1, name: "alice", n: 10 }]),
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.preview.canExecute, true, r.preview.blockingReason);
      assert.deepEqual(r.preview.sampleRows, [[1, "alice", 10]]);
    });
  });

  // ── /api/import/execute ─────────────────────────────────────

  describe("POST /api/import/execute", () => {
    test("3 行入库：affectedRows === 3，查库确认值正确", async () => {
      const r = await request(server.port, "POST", "/api/import/execute", {
        connectionId,
        table: "imp",
        format: "csv",
        text: "id,name,n\n1,alice,10\n2,bob,20\n3,carol,30\n",
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.affectedRows, 3);
      assert.equal(typeof r.elapsedMs, "number");
      const rows = readTable(fixture.dbPath, "SELECT id,name,n FROM imp ORDER BY id");
      assert.deepEqual(rows.map((x) => [x.id, x.name, x.n]), [
        [1, "alice", 10],
        [2, "bob", 20],
        [3, "carol", 30],
      ]);
    });

    test("执行失败整体回滚：第 2 行违反唯一约束 → ok:false，库里一行都没进去", async () => {
      const r = await request(server.port, "POST", "/api/import/execute", {
        connectionId,
        table: "uniq",
        format: "csv",
        // 第 1 行新、第 2 行与已有 999 冲突 → 整体事务回滚，第 1 行也不能留下
        text: "id,email\n100,fresh@example.com\n101,taken@example.com\n",
      });
      assert.equal(r.ok, false, "整体失败应报错");
      assert.match(String(r.error), /UNIQUE|constraint/i, `错误应来自库约束，实得：${r.error}`);
      const rows = readTable(fixture.dbPath, "SELECT id FROM uniq ORDER BY id");
      assert.deepEqual(rows.map((x) => x.id), [999], "第 1 行不该落库（回滚），只剩原有那行");
    });

    test("执行时重新解析：不信任前端回传的转换结果", async () => {
      // 前端若回传了伪造的 mapping / convertedRows，后端必须忽略，
      // 以 text 重新解析为准。这里 text 里 n 是 10，若后端信任伪造值就会写成 999。
      const r = await request(server.port, "POST", "/api/import/execute", {
        connectionId,
        table: "imp",
        format: "csv",
        text: "id,name,n\n1,alice,10\n",
        mapping: [{ fileColumn: "n", targetColumn: "n", convertOk: true }],
        convertedRows: [[1, "HACKED", 999]],
        rows: [[1, "HACKED", 999]],
      });
      assert.equal(r.ok, true, r.error);
      const rows = readTable(fixture.dbPath, "SELECT id,name,n FROM imp ORDER BY id");
      assert.deepEqual(rows.map((x) => [x.id, x.name, x.n]), [[1, "alice", 10]], "只信 text，不信回传结果");
    });

    test("缺 table → ok:false", async () => {
      const r = await request(server.port, "POST", "/api/import/execute", {
        connectionId,
        format: "csv",
        text: "id,name,n\n1,a,1\n",
      });
      assert.equal(r.ok, false);
      assert.match(String(r.error), /table/);
    });

    test("表不存在 → ok:false", async () => {
      const r = await request(server.port, "POST", "/api/import/execute", {
        connectionId,
        table: "no_such_table",
        format: "csv",
        text: "id,name,n\n1,a,1\n",
      });
      assert.equal(r.ok, false);
      assert.match(String(r.error), /no_such_table|不存在/);
    });

    test("未知格式 → ok:false", async () => {
      const r = await request(server.port, "POST", "/api/import/execute", {
        connectionId,
        table: "imp",
        format: "xlsx",
        text: "whatever",
      });
      assert.equal(r.ok, false);
      assert.match(String(r.error), /csv|json|格式/i);
    });
  });
});
