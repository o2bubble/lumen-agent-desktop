// ── 「打开 .sql …」的纯逻辑：消息形状 / requestId 匹配 / 超时状态机（票 01）──
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/sql-file-ui.test.mjs
//
// 期望值全部是**手写的协议字面量**（宿主协议原文），不从实现里取常量。

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  buildPickFileRequest,
  parsePickFileResult,
  createPickFileWaiter,
  PICK_TIMEOUT_MS,
  TIMEOUT_MESSAGE,
  toDangerStatements,
} = require("./sql-file-ui.cjs");

describe("buildPickFileRequest", () => {
  test("上行消息形状与宿主协议一致（source/kind/payload.filters）", () => {
    const msg = buildPickFileRequest({ requestId: "r-1", plugin: "dbx" });
    assert.equal(msg.source, "plugin:viewer:dbx");
    assert.equal(msg.kind, "pick-open-file");
    assert.equal(msg.payload.requestId, "r-1");
    assert.deepEqual(msg.payload.filters, [{ name: "SQL 文件", extensions: ["sql"] }]);
  });
});

describe("parsePickFileResult", () => {
  const ev = (data) => ({ data });

  test("匹配 requestId → { path }", () => {
    const msg = {
      source: "plugin:host",
      kind: "pick-open-file-result",
      payload: { requestId: "r-1", path: "C:\\db\\a.sql" },
    };
    assert.deepEqual(parsePickFileResult(msg, "r-1"), { path: "C:\\db\\a.sql" });
  });

  test("path 为 null（用户取消）→ { path: null }，调用方静默", () => {
    const msg = {
      source: "plugin:host",
      kind: "pick-open-file-result",
      payload: { requestId: "r-1", path: null },
    };
    assert.deepEqual(parsePickFileResult(msg, "r-1"), { path: null });
  });

  test("requestId 不匹配 / 来源不对 / 形状不对 → null", () => {
    const base = { source: "plugin:host", kind: "pick-open-file-result", payload: { requestId: "other", path: "x" } };
    assert.equal(parsePickFileResult(base, "r-1"), null);
    assert.equal(parsePickFileResult({ ...base, source: "plugin:viewer:dbx" }, "other"), null);
    assert.equal(parsePickFileResult({ ...base, kind: "theme" }, "other"), null);
    assert.equal(parsePickFileResult(null, "r-1"), null);
    assert.equal(parsePickFileResult(ev(undefined), "r-1"), null);
  });
});

describe("createPickFileWaiter（超时状态机）", () => {
  test("收到结果 → resolve 并清理定时器", async () => {
    const w = createPickFileWaiter();
    const p = w.promise;
    w.handle({ source: "plugin:host", kind: "pick-open-file-result", payload: { requestId: w.requestId, path: "/a.sql" } });
    assert.deepEqual(await p, { path: "/a.sql" });
  });

  test(`${PICK_TIMEOUT_MS}ms 无响应 → resolve { timeout: true }，并给出提示文案`, async () => {
    const w = createPickFileWaiter({ timeoutMs: 15 });
    const r = await w.promise;
    assert.deepEqual(r, { timeout: true });
    assert.match(TIMEOUT_MESSAGE, /不支持选文件/);
  });

  test("超时之后再到结果 → 忽略（不会二次 resolve）", async () => {
    const w = createPickFileWaiter({ timeoutMs: 10 });
    await w.promise;
    let count = 0;
    w.promise.then(() => count++);
    w.handle({ source: "plugin:host", kind: "pick-open-file-result", payload: { requestId: w.requestId, path: "/late.sql" } });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(count, 1);
  });

  test("cancel() → resolve { cancelled: true } 并清理", async () => {
    const w = createPickFileWaiter({ timeoutMs: 1000 });
    w.cancel();
    assert.deepEqual(await w.promise, { cancelled: true });
  });

  test("默认超时是 60s", () => {
    assert.equal(PICK_TIMEOUT_MS, 60_000);
  });
});

describe("toDangerStatements：服务端 {keyword,text} → 弹窗 {reason,sql}", () => {
  test("keyword 映射成 reason，text 映射成 sql", () => {
    const out = toDangerStatements([
      { keyword: "DROP", text: "DROP TABLE t" },
      { keyword: "DELETE", text: "DELETE FROM t" },
    ]);
    assert.deepEqual(out, [
      { reason: "DROP", sql: "DROP TABLE t" },
      { reason: "DELETE", sql: "DELETE FROM t" },
    ]);
  });

  test("空数组 / undefined → []", () => {
    assert.deepEqual(toDangerStatements([]), []);
    assert.deepEqual(toDangerStatements(undefined), []);
  });
});
