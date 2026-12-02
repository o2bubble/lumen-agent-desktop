// ── .sql 文件读取的纯逻辑（票 01）──
//
// 运行: cd packages/plugins/dbx && node --test lib/sql-file.test.mjs
//
// 期望值都是**手写的字节序列**，不调用实现里用的同一个函数（避免同义反复）：
//   · UTF-8 BOM = EF BB BF
//   · UTF-16 LE BOM = FF FE，UTF-16 BE BOM = FE FF

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { decodeSqlFile, summarizeSqlFile, readSqlFileSync, MAX_SQL_FILE_BYTES } = require("./sql-file.cjs");

// 假 IO：把「文件系统」压成两张表 —— 避免为了测「是目录」去写真目录
function fakeIo(files) {
  return {
    statSync: (p) => {
      if (!(p in files)) throw new Error("ENOENT");
      return { size: files[p].size, isFile: () => files[p].isFile !== false };
    },
    readFileSync: (p) => Buffer.from(files[p].size === undefined ? "" : "x".repeat(files[p].size)),
  };
}

describe("decodeSqlFile", () => {
  test("纯 UTF-8（无 BOM）原样返回", () => {
    const buf = Buffer.from("SELECT 1;", "utf8");
    assert.deepEqual(decodeSqlFile(buf), { ok: true, text: "SELECT 1;" });
  });

  test("UTF-8 BOM 被去掉，正文不受影响", () => {
    const bytes = [0xef, 0xbb, 0xbf, ...Buffer.from("SELECT '中文';", "utf8")];
    assert.deepEqual(decodeSqlFile(Buffer.from(bytes)), { ok: true, text: "SELECT '中文';" });
  });

  test("UTF-16 LE BOM → 拒绝并明确让另存为 UTF-8", () => {
    // "A;" 的 UTF-16LE 是 41 00 3B 00
    const buf = Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x3b, 0x00]);
    const r = decodeSqlFile(buf);
    assert.equal(r.ok, false);
    assert.match(r.error, /UTF-8/);
  });

  test("UTF-16 BE BOM → 同样拒绝", () => {
    const buf = Buffer.from([0xfe, 0xff, 0x00, 0x41, 0x00, 0x3b]);
    const r = decodeSqlFile(buf);
    assert.equal(r.ok, false);
    assert.match(r.error, /UTF-8/);
  });

  test("空文件 → ok，空文本", () => {
    assert.deepEqual(decodeSqlFile(Buffer.alloc(0)), { ok: true, text: "" });
  });
});

describe("summarizeSqlFile", () => {
  test("head 取前 N 行（默认 20），多余部分不进 head（CRLF 与 LF 都按行数切）", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `SELECT ${i};`);
    for (const eol of ["\n", "\r\n"]) {
      const s = summarizeSqlFile(lines.join(eol));
      const headLines = s.head.split(/\r\n|\n/);
      assert.equal(headLines.length, 20, `eol=${JSON.stringify(eol)}`);
      assert.equal(headLines[0], "SELECT 0;");
      assert.equal(headLines[19], "SELECT 19;");
    }
  });

  test("statementCount 数非空语句（注释/字符串里的分号不算）", () => {
    const sql = `-- DROP 只是注释
CREATE TABLE a(id INT);
INSERT INTO a VALUES (1);
SELECT 'a;b' AS x;
`;
    const s = summarizeSqlFile(sql);
    assert.equal(s.statementCount, 3);
  });

  test("空文本 → head 为空、条数 0", () => {
    const s = summarizeSqlFile("");
    assert.equal(s.head, "");
    assert.equal(s.statementCount, 0);
  });

  test("maxLines 可覆盖", () => {
    const s = summarizeSqlFile("a\nb\nc", { maxLines: 2 });
    assert.equal(s.head, "a\nb");
  });
});

describe("readSqlFileSync", () => {
  test("相对路径拒绝", () => {
    const r = readSqlFileSync("a.sql", fakeIo({}));
    assert.equal(r.ok, false);
    assert.match(r.error, /绝对路径/);
  });

  test("不存在 → ok:false", () => {
    const r = readSqlFileSync("/tmp/a.sql", fakeIo({}));
    assert.equal(r.ok, false);
  });

  test("是目录 → ok:false", () => {
    const r = readSqlFileSync("/tmp/d", fakeIo({ "/tmp/d": { size: 0, isFile: false } }));
    assert.equal(r.ok, false);
    assert.match(r.error, /不是普通文件/);
  });

  test("大小等于上限放行，超 1 字节拒绝", () => {
    const ok = readSqlFileSync("/t/a.sql", fakeIo({ "/t/a.sql": { size: MAX_SQL_FILE_BYTES } }));
    assert.equal(ok.ok, true);
    const bad = readSqlFileSync("/t/a.sql", fakeIo({ "/t/a.sql": { size: MAX_SQL_FILE_BYTES + 1 } }));
    assert.equal(bad.ok, false);
    assert.match(bad.error, /8\s*MB/i);
  });

  test("Windows 盘符路径算绝对路径", () => {
    const winPath = String.raw`C:\db\a.sql`;
    const r = readSqlFileSync(winPath, fakeIo({ [winPath]: { size: 3 } }));
    assert.equal(r.ok, true);
  });
});
