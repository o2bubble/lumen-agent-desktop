// ── 执行 .sql 文件：两个端点（票 01）──
//
// 运行: cd packages/plugins/dbx && DBX_DATA_DIR=$(mktemp -d) node --test server.sqlfile.test.cjs
//
// 真 server + 真引擎 + 临时 SQLite；文件写到临时目录，**不碰仓库**。
//
// 这里钉死的是「防的是人」的那条设计：执行前重算 sha256 和预览时的不一致
// → 拒绝**且真的没执行**（断言库里的行数没变，而不是只看返回了 ok:false）。

process.env.DBX_NO_LISTEN = "1"; // 必须在 require server.cjs 之前

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { makeDbFile, startServer, request, addSqliteSource } = require("./test-helpers.cjs");

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

// 造一个「目标表为空」的库；脚本负责插数据，便于用行数判断有没有执行
function makeTargetDb() {
  return makeDbFile("sqlfile", (db) => {
    db.exec("CREATE TABLE kv(k TEXT PRIMARY KEY, v INTEGER NOT NULL)");
  });
}

function countRows(dbPath, table) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  } finally {
    db.close();
  }
}

describe("执行 .sql 文件端点", () => {
  let server;
  let fixture;
  let connectionId;
  let tmpDir;

  const writeFile = (name, content) => {
    const p = path.join(tmpDir, name);
    fs.writeFileSync(p, content);
    return p;
  };

  const preview = (body) => request(server.port, "POST", "/api/sql-file/preview", body);
  const execute = (body) => request(server.port, "POST", "/api/sql-file/execute", body);

  before(async () => {
    fixture = makeTargetDb();
    server = await startServer(process.env.DBX_DATA_DIR);
    connectionId = await addSqliteSource(server.port, "sqlfile-fixture", fixture.dbPath);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbx-sqlfile-"));
  });

  after(() => {
    server?.child.kill();
    try { fs.rmSync(fixture.dir, { recursive: true, force: true }); } catch { /* 尽力 */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 尽力 */ }
  });

  describe("preview", () => {
    test("正常文件 → path/size/sha256/head/dangerous 齐全", async () => {
      const sql = "INSERT INTO kv(k,v) VALUES ('a', 1);\nINSERT INTO kv(k,v) VALUES ('b', 2);\n";
      const p = writeFile("ok.sql", sql);
      const r = await preview({ path: p });
      assert.equal(r.ok, true, r.error);
      const res = r.result;
      assert.equal(res.path, p);
      assert.equal(res.size, Buffer.byteLength(sql));
      // 期望哈希用「读文件后重算」，与被测实现走同一条 readFile 路径但独立计算
      assert.equal(res.sha256, sha256(fs.readFileSync(p)));
      assert.equal(res.sha256, sha256(Buffer.from(sql, "utf8")));
      assert.match(res.head, /INSERT INTO kv/);
      assert.deepEqual(res.dangerous, []);
      assert.equal(res.tooLarge, undefined);
    });

    test("危险清单：DROP / 无 WHERE 的 DELETE 命中，字符串字面量里的关键字不算", async () => {
      const p = writeFile(
        "danger.sql",
        "SELECT 'DROP TABLE x';\nDROP TABLE kv;\nDELETE FROM kv;\n-- DROP TABLE 注释\n",
      );
      const r = await preview({ path: p });
      assert.equal(r.ok, true, r.error);
      const kws = r.result.dangerous.map((d) => d.keyword);
      assert.deepEqual(kws, ["DROP", "DELETE"]);
      for (const d of r.result.dangerous) {
        assert.equal(typeof d.keyword, "string");
        assert.equal(typeof d.text, "string");
      }
    });

    test("UTF-16 LE 文件 → ok:false 并提示另存为 UTF-8", async () => {
      const p = path.join(tmpDir, "utf16.sql");
      // "SELECT 1;" 的 UTF-16LE + BOM —— 手写，不依赖 Buffer.from 的编码参数
      const bytes = [0xff, 0xfe];
      for (const ch of "SELECT 1;") bytes.push(ch.charCodeAt(0), 0);
      fs.writeFileSync(p, Buffer.from(bytes));
      const r = await preview({ path: p });
      assert.equal(r.ok, false);
      assert.match(r.error, /UTF-8/);
    });

    test("非绝对路径 → ok:false", async () => {
      const r = await preview({ path: "relative.sql" });
      assert.equal(r.ok, false);
      assert.match(r.error, /绝对路径/);
    });

    test("不存在 / 是目录 → ok:false", async () => {
      const r1 = await preview({ path: path.join(tmpDir, "nope.sql") });
      assert.equal(r1.ok, false);
      const r2 = await preview({ path: tmpDir });
      assert.equal(r2.ok, false);
    });

    test("超过 8 MB → ok:false 并说明上限", async () => {
      const p = path.join(tmpDir, "big.sql");
      fs.writeFileSync(p, Buffer.alloc(8 * 1024 * 1024 + 1, 0x20));
      const r = await preview({ path: p });
      assert.equal(r.ok, false);
      assert.match(r.error, /8\s*MB/i);
    });
  });

  describe("execute", () => {
    const SCRIPT = "INSERT INTO kv(k,v) VALUES ('x', 10);\nINSERT INTO kv(k,v) VALUES ('y', 20);\n";

    test("expectedHash 与当前文件不符 → 拒绝，且库里一行都没写", async () => {
      // 用独立的表，避免与其它用例互相影响行数
      const db2 = makeDbFile("sqlfile-hash", (db) => {
        db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY)");
      });
      try {
        const cid = await addSqliteSource(server.port, "sqlfile-hash", db2.dbPath);
        const script = "INSERT INTO t(id) VALUES (1); INSERT INTO t(id) VALUES (2);";
        const p = writeFile("hash.sql", script);
        const pv = await preview({ path: p });
        assert.equal(pv.ok, true, pv.error);

        // 预览之后文件被改 —— 用**不同内容**，哈希必然变
        fs.writeFileSync(p, "INSERT INTO t(id) VALUES (99);");

        const r = await execute({
          connectionId: cid,
          path: p,
          expectedHash: pv.result.sha256,
        });
        assert.equal(r.ok, false, "哈希不符必须拒绝");
        assert.match(r.error, /修改/);
        assert.equal(countRows(db2.dbPath, "t"), 0, "拒绝时绝不能执行");
      } finally {
        try { fs.rmSync(db2.dir, { recursive: true, force: true }); } catch {}
      }
    });

    test("expectedHash 相符 → 真执行，2 行写入", async () => {
      const db3 = makeDbFile("sqlfile-run", (db) => {
        db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT)");
      });
      try {
        const cid = await addSqliteSource(server.port, "sqlfile-run", db3.dbPath);
        const script = "INSERT INTO t(id,name) VALUES (1,'a'); INSERT INTO t(id,name) VALUES (2,'b');";
        const p = writeFile("run.sql", script);
        const pv = await preview({ path: p });
        assert.equal(pv.ok, true, pv.error);

        const r = await execute({
          connectionId: cid,
          path: p,
          expectedHash: pv.result.sha256,
        });
        assert.equal(r.ok, true, r.error);
        // 形状与 /api/query 同一个 result（多语句 → kind:"script"）
        assert.equal(r.result.kind, "script");
        assert.equal(r.result.statements.length, 2);
        assert.equal(countRows(db3.dbPath, "t"), 2);
      } finally {
        try { fs.rmSync(db3.dir, { recursive: true, force: true }); } catch {}
      }
    });

    test("历史记录不含整份脚本，sql 字段是「-- 文件: …」摘要", async () => {
      const db4 = makeDbFile("sqlfile-hist", (db) => {
        db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY)");
      });
      try {
        const cid = await addSqliteSource(server.port, "sqlfile-hist", db4.dbPath);
        const p = writeFile("hist.sql", "INSERT INTO t(id) VALUES (7);");
        const pv = await preview({ path: p });
        const r = await execute({ connectionId: cid, path: p, expectedHash: pv.result.sha256 });
        assert.equal(r.ok, true, r.error);

        const hist = await request(server.port, "GET", "/api/history");
        assert.equal(hist.ok, true, hist.error);
        const entry = (hist.history ?? []).find((h) => h.connectionId === cid);
        assert.ok(entry, "应有该连接的历史记录");
        assert.match(entry.sql, /-- 文件: hist\.sql/);
        assert.doesNotMatch(entry.sql, /VALUES \(7\)/, "历史里不得出现整份脚本正文");
      } finally {
        try { fs.rmSync(db4.dir, { recursive: true, force: true }); } catch {}
      }
    });

    test("缺 expectedHash → 拒绝（不能跳过比对）", async () => {
      const p = writeFile("nohash.sql", SCRIPT);
      const r = await execute({ connectionId, path: p });
      assert.equal(r.ok, false);
    });
  });
});
