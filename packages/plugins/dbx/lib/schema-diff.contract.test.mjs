// ── 跨层契约：服务端响应 ↔ 前端类型（ui/src/types/diff.ts）────────────
//
// 运行: cd packages/plugins/dbx && node --test lib/schema-diff.contract.test.mjs
//
// ## 为什么单独有这一份
//
// 服务端与前端各自按 spec D2 写了一份形状声明（`lib/schema-diff.d.cts` /
// `ui/src/types/diff.ts`）。**TypeScript 管不到 HTTP 边界**：服务端把
// `columnCount.right` 改成 `rightCount`，前端读出来就是 undefined，
// 界面上只是少显示一个数字 —— 不报错、不崩、也不影响其它测试。
//
// 所以这里拿**真实端点的响应**逐字段核对前端会读的每一个名字与类型。
// 前端改字段名时也要同步改这里（和 types/diff.ts 一起）。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const PLUGIN_DIR = path.resolve(import.meta.dirname, "..");

function makeDb(tag, ddl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dbx-diffc-${tag}-`));
  const dbPath = path.join(dir, "test.db");
  return { dir, dbPath, ddl };
}

function writeDb(f) {
  const db = new DatabaseSync(f.dbPath);
  try {
    db.exec(f.ddl);
  } finally {
    db.close();
  }
  return f;
}

function post(port, p, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body ?? {});
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: p,
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (e) {
            reject(new Error(String(e)));
          }
        });
      },
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function startServer(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["server.cjs"], {
      cwd: PLUGIN_DIR,
      env: { ...process.env, DBX_NO_LISTEN: undefined, DBX_DATA_DIR: dataDir, DBX_SECRET_KEY: "6".repeat(64) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error("插件进程 30 秒内没有报告端口"));
    }, 30000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      const m = /PLUGIN_PORT=(\d+)/.exec(chunk);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ child, port: Number(m[1]) });
      }
    });
    child.stderr.on("data", () => {});
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`插件进程提前退出，code=${code}`));
    });
  });
}

// ── 形状校验器（逐条对齐 ui/src/types/diff.ts）────────────────────
const STATUSES = new Set(["same", "onlyLeft", "onlyRight", "changed"]);

function isObj(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function expectKeys(obj, keys, where) {
  for (const k of keys) assert.ok(isObj(obj) && k in obj, `${where} 缺少字段 ${k}`);
}
function expectStringArray(v, where) {
  assert.ok(Array.isArray(v) && v.every((x) => typeof x === "string"), `${where} 应是字符串数组`);
}

function checkColumnValue(v, where) {
  expectKeys(v, ["type", "nullable", "pk", "default"], where);
  assert.equal(typeof v.type, "string", `${where}.type`);
  assert.equal(typeof v.nullable, "boolean", `${where}.nullable`);
  assert.equal(typeof v.pk, "boolean", `${where}.pk`);
  assert.ok(v.default === null || typeof v.default === "string", `${where}.default`);
}

function checkIndexValue(v, where) {
  expectKeys(v, ["unique", "columns"], where);
  assert.equal(typeof v.unique, "boolean", `${where}.unique`);
  expectStringArray(v.columns, `${where}.columns`);
}

function checkFkValue(v, where) {
  expectKeys(v, ["columns", "refTable", "refColumns"], where);
  expectStringArray(v.columns, `${where}.columns`);
  assert.equal(typeof v.refTable, "string", `${where}.refTable`);
  expectStringArray(v.refColumns, `${where}.refColumns`);
  if ("refSchema" in v) assert.equal(typeof v.refSchema, "string", `${where}.refSchema`);
}

function checkItems(items, valueCheck, where) {
  assert.ok(Array.isArray(items), `${where} 应是数组`);
  for (const it of items) {
    expectKeys(it, ["name", "status"], `${where} 的条目`);
    assert.equal(typeof it.name, "string");
    assert.ok(STATUSES.has(it.status), `${where}.${it.name} 的 status=${it.status}`);
    if (it.status === "changed") {
      expectStringArray(it.fields, `${where}.${it.name}.fields`);
      assert.ok(it.fields.length > 0, `${where}.${it.name} changed 但 fields 为空`);
      assert.ok("left" in it && "right" in it, `${where}.${it.name} changed 必须两侧都有值`);
    }
    if (it.status === "onlyLeft") assert.ok("left" in it && !("right" in it), `${where}.${it.name} onlyLeft 只带 left`);
    if (it.status === "onlyRight") assert.ok("right" in it && !("left" in it), `${where}.${it.name} onlyRight 只带 right`);
    if (it.status === "same") assert.ok("left" in it, `${where}.${it.name} same 带左侧值（详情面板要显示）`);
    if (it.left !== undefined) valueCheck(it.left, `${where}.${it.name}.left`);
    if (it.right !== undefined) valueCheck(it.right, `${where}.${it.name}.right`);
  }
}

function checkCounts(c, where) {
  expectKeys(c, ["onlyLeft", "onlyRight", "changed"], where);
  for (const k of ["onlyLeft", "onlyRight", "changed"]) {
    assert.equal(typeof c[k], "number", `${where}.${k}`);
  }
}

function checkSchemaDiff(d) {
  expectKeys(d, ["left", "right", "summary", "tables", "truncated", "coverage", "notes"], "diff");

  for (const side of ["left", "right"]) {
    const s = d[side];
    expectKeys(s, ["connectionId", "database", "dialect", "tables", "columns"], `diff.${side}`);
    assert.equal(typeof s.connectionId, "string");
    assert.ok(s.database === null || typeof s.database === "string");
    assert.equal(typeof s.dialect, "string");
    assert.equal(typeof s.tables, "number");
    assert.equal(typeof s.columns, "number");
  }

  assert.deepEqual(Object.keys(d.summary.tables).sort(), ["changed", "onlyLeft", "onlyRight", "same"]);
  checkCounts(d.summary.columns, "summary.columns");
  assert.ok(d.summary.indexes === null || isObj(d.summary.indexes), "summary.indexes 是对象或 null");
  if (d.summary.indexes) checkCounts(d.summary.indexes, "summary.indexes");
  assert.ok(d.summary.foreignKeys === null || isObj(d.summary.foreignKeys), "summary.foreignKeys 是对象或 null");
  if (d.summary.foreignKeys) checkCounts(d.summary.foreignKeys, "summary.foreignKeys");

  assert.equal(typeof d.truncated, "boolean");
  expectKeys(d.coverage, ["indexes", "foreignKeys"], "coverage");
  assert.equal(typeof d.coverage.indexes, "boolean");
  assert.equal(typeof d.coverage.foreignKeys, "boolean");
  expectStringArray(d.notes, "notes");

  assert.ok(Array.isArray(d.tables));
  for (const t of d.tables) {
    expectKeys(t, ["name", "status", "columnCount"], `table ${t.name}`);
    assert.equal(typeof t.name, "string");
    assert.ok(STATUSES.has(t.status));
    expectKeys(t.columnCount, ["left", "right"], `table ${t.name}.columnCount`);
    for (const k of ["left", "right"]) {
      const v = t.columnCount[k];
      assert.ok(v === null || typeof v === "number", `table ${t.name}.columnCount.${k}`);
    }
    if (t.status === "same") {
      assert.ok(!("columns" in t) && !("indexes" in t) && !("foreignKeys" in t), `same 表 ${t.name} 不该带明细`);
      continue;
    }
    checkItems(t.columns, checkColumnValue, `table ${t.name}.columns`);
    if (d.coverage.indexes) checkItems(t.indexes, checkIndexValue, `table ${t.name}.indexes`);
    else assert.ok(!("indexes" in t), `索引未覆盖时不该有 ${t.name}.indexes`);
    if (d.coverage.foreignKeys) checkItems(t.foreignKeys, checkFkValue, `table ${t.name}.foreignKeys`);
    else assert.ok(!("foreignKeys" in t), `外键未覆盖时不该有 ${t.name}.foreignKeys`);
  }
}

// ── 真实端点 → 形状 ────────────────────────────────────────────────
test("真实 /api/schema-diff 响应逐字段符合 ui/src/types/diff.ts", async () => {
  const A = writeDb(
    makeDb(
      "a",
      `CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, age INTEGER);
       CREATE TABLE only_a(id INTEGER PRIMARY KEY);
       CREATE TABLE with_fk(id INTEGER PRIMARY KEY, uid INTEGER REFERENCES users(id));
       CREATE INDEX ix_age ON users(age);`,
    ),
  );
  const B = writeDb(
    makeDb(
      "b",
      `CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT, age INTEGER, nick TEXT);
       CREATE TABLE only_b(id INTEGER PRIMARY KEY);
       CREATE TABLE with_fk(id INTEGER PRIMARY KEY, uid INTEGER);`,
    ),
  );

  const server = await startServer(A.dir);
  try {
    const addA = await post(server.port, "/__mcp", { tool: "dbx_add_source", args: { name: "ca", dbType: "sqlite", host: A.dbPath, port: 0 } });
    const addB = await post(server.port, "/__mcp", { tool: "dbx_add_source", args: { name: "cb", dbType: "sqlite", host: B.dbPath, port: 0 } });
    assert.equal(addA.ok, true, addA.error);
    assert.equal(addB.ok, true, addB.error);
    const idOf = (r) => /id:\s*([0-9a-f-]{36})/.exec(r.text || "")?.[1];
    const connA = idOf(addA);
    const connB = idOf(addB);
    assert.ok(connA && connB);

    const res = await post(server.port, "/api/schema-diff", {
      left: { connectionId: connA },
      right: { connectionId: connB },
    });
    assert.equal(res.ok, true, res.error);

    // 先确认夹具真的造出了三层差异 —— 否则形状校验等于什么都没验
    const d = res.result.diff;
    assert.ok(d.tables.some((t) => t.status === "onlyLeft"), "夹具应有仅在左的表");
    assert.ok(d.tables.some((t) => t.status === "onlyRight"), "夹具应有仅在右的表");
    const users = d.tables.find((t) => t.name === "users");
    assert.ok(users.columns.some((c) => c.status === "changed"), "users 应有改过的列");
    assert.ok(users.columns.some((c) => c.status === "same"), "users 应有未变的列（same 行要能带值显示上下文）");
    assert.ok(users.indexes.some((i) => i.status === "onlyLeft"), "users 应有只在左侧的索引");
    const fkTable = d.tables.find((t) => t.name === "with_fk");
    assert.ok(fkTable.foreignKeys.some((f) => f.status === "onlyLeft"), "with_fk 应有只在左侧的外键");

    checkSchemaDiff(d);
  } finally {
    server.child.kill();
    for (const f of [A, B]) {
      try { fs.rmSync(f.dir, { recursive: true, force: true }); } catch {}
    }
  }
});
