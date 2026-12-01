// ── 待批列表拉取的防乱序 ──────────────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test --test-concurrency=1 src/lib/ai-safety-view.test.mjs
//
// 轮询每 2s 一发。网络抖动时旧请求可能晚于新请求回来 —— 旧响应若覆盖新响应，
// 列表会被倒回到旧数据：已处理掉的审批项闪回来、红点数闪一下复原。
// 只认**最后一次发出**的那一发的响应。

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createPendingFetcher } = require("./ai-safety-view.cjs");

/** 记录每次 set 的 pending，并按「谁最后写」断言。 */
function recorder() {
  const writes = [];
  return { writes, set: (partial) => writes.push(partial.pending.map((i) => i.id)) };
}

/** 每次调用 get 都给出一个由测试手动 resolve/reject 的 promise。 */
function deferringGet() {
  const pending = [];
  const get = (path) => {
    assert.equal(path, "/api/ai-approvals");
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  };
  return { pending, get };
}

test("乱序：旧请求后到 → 丢弃；新请求的结果生效", async () => {
  const { get, pending } = deferringGet();
  const f = createPendingFetcher();
  const { writes, set } = recorder();

  const first = f.fetchPending(set, get);   // 第 1 发
  const second = f.fetchPending(set, get);  // 第 2 发（更新）

  // 第 2 发先回
  pending[1].resolve({ ok: true, items: [{ id: "new" }] });
  await second;
  // 第 1 发后回 —— 必须被丢弃
  pending[0].resolve({ ok: true, items: [{ id: "old" }] });
  await first;

  assert.deepEqual(writes, [["new"]], "只应有最新一发的写入，旧响应不得覆盖");
});

test("顺序正常：单发 → 写入其 items", async () => {
  const { get, pending } = deferringGet();
  const f = createPendingFetcher();
  const { writes, set } = recorder();

  const p = f.fetchPending(set, get);
  pending[0].resolve({ ok: true, items: [{ id: "a" }, { id: "b" }] });
  await p;
  assert.deepEqual(writes, [["a", "b"]]);
});

test("失败静默：拒绝时不清空上一次的列表", async () => {
  const { get, pending } = deferringGet();
  const f = createPendingFetcher();
  const { writes, set } = recorder();

  const p = f.fetchPending(set, get);
  pending[0].reject(new Error("网络抖动"));
  await p; // 不抛
  assert.deepEqual(writes, [], "失败不应写入空列表（保留上一次）");
});

test("items 非法（缺省/非数组）→ 落成空数组，不保留 undefined", async () => {
  const { get, pending } = deferringGet();
  const f = createPendingFetcher();
  const { writes, set } = recorder();

  const p = f.fetchPending(set, get);
  pending[0].resolve({ ok: true });
  await p;
  assert.deepEqual(writes, [[]]);
});
