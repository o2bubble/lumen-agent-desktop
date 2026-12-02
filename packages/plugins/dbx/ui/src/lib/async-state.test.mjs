// ── 「取数 → 状态」小资源（纯逻辑）──────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/async-state.test.mjs
//
// 这里钉住的是 store 依赖的四件事：状态迁移、守卫（旧响应一个字都不写）、
// 错误文案、hook 合并顺序。store 本身（zustand）不测 —— 把那层接到 set 上
// 是机械的，逻辑全在这里。

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { messageOf, createRequestGuard, createAsyncResource } = require("./async-state.cjs");

/** 收下所有 set 调用的假 store。 */
function recorder() {
  const writes = [];
  return {
    writes,
    set: (partial) => writes.push(partial),
    /** 最新一次写入。 */
    last: () => writes[writes.length - 1],
  };
}

// ── messageOf ───────────────────────────────────────────────────

test("messageOf：Error 用 message；非 Error 用 String()", () => {
  assert.equal(messageOf(new Error("坏了")), "坏了");
  assert.equal(messageOf("就是一句话"), "就是一句话");
  assert.equal(messageOf({ message: "像 Error 的对象" }), "像 Error 的对象");
  // 无 message 的普通对象 → String 会给出 [object Object]，与改造前各 store 的写法一致
  assert.equal(messageOf(null), "null");
});

test("messageOf：Error 的 message 是空串时回落到 String(e)", () => {
  const e = new Error("");
  assert.equal(messageOf(e), "Error");
});

// ── 守卫 ────────────────────────────────────────────────────────

test("createRequestGuard：只有最新 token 是 current", () => {
  const g = createRequestGuard();
  const a = g.next();
  const b = g.next();
  assert.equal(g.isCurrent(a), false);
  assert.equal(g.isCurrent(b), true);
});

test("createRequestGuard：不同的守卫互不影响", () => {
  const a = createRequestGuard();
  const b = createRequestGuard();
  const ta = a.next();
  b.next();
  assert.equal(a.isCurrent(ta), true);
});

// ── load：成功 / 失败 ───────────────────────────────────────────

test("load 成功：loading → done，value 写入指定字段，error 清空", async () => {
  const r = recorder();
  const res = createAsyncResource({ value: "plan" });

  const out = await res.load(r.set, async () => ({ statements: [] }));

  assert.deepEqual(out, { ok: true, value: { statements: [] } });
  assert.deepEqual(r.writes[0], { status: "loading", error: null });
  assert.deepEqual(r.last(), { status: "done", error: null, plan: { statements: [] } });
});

test("load 失败：loading → error，错误文案来自 messageOf，value 清成 null", async () => {
  const r = recorder();
  const res = createAsyncResource({ value: "plan" });

  const out = await res.load(r.set, async () => {
    throw new Error("端点没返回计划");
  });

  assert.deepEqual(out, { ok: false });
  assert.deepEqual(r.last(), { status: "error", error: "端点没返回计划", plan: null });
});

test("load：value 未配置时不自动写数据字段", async () => {
  const r = recorder();
  const res = createAsyncResource();
  await res.load(r.set, async () => 42);
  assert.deepEqual(r.last(), { status: "done", error: null });
});

test("load：doneStatus 可定制（historyStore 成功后回 idle）", async () => {
  const r = recorder();
  const res = createAsyncResource({ doneStatus: "idle" });
  await res.load(r.set, async () => []);
  assert.equal(r.last().status, "idle");
});

test("load：busyStatus 可定制（syncStore 的执行态叫 running）", async () => {
  const r = recorder();
  const res = createAsyncResource({ busyStatus: "running", status: "execStatus" });
  await res.load(r.set, async () => 1);
  assert.equal(r.writes[0].execStatus, "running");
});

// ── load：竞态 ──────────────────────────────────────────────────

test("load：旧响应晚到 → 一个字都不写（连 error 也不写）", async () => {
  const r = recorder();
  const res = createAsyncResource({ value: "data" });

  let releaseSlow;
  const slow = res.load(r.set, () => new Promise((resolve) => {
    releaseSlow = () => resolve("slow");
  }));
  const fast = res.load(r.set, async () => "fast");

  await fast;
  const writesAfterFast = r.writes.length;
  releaseSlow();
  const slowOut = await slow;

  assert.deepEqual(slowOut, { ok: false }, "被取代的请求 ok=false");
  assert.equal(r.writes.length, writesAfterFast, "旧响应不许再 set");
  assert.equal(r.last().data, "fast");
});

test("load：旧请求失败也不许把新结果覆盖成 error", async () => {
  const r = recorder();
  const res = createAsyncResource({ value: "data" });

  let failSlow;
  const slow = res.load(r.set, () => new Promise((_, reject) => {
    failSlow = () => reject(new Error("慢的失败了"));
  }));
  await res.load(r.set, async () => "fast");
  const writesAfterFast = r.writes.length;

  failSlow();
  await slow;

  assert.equal(r.writes.length, writesAfterFast);
  assert.equal(r.last().status, "done");
});

test("cancel：在途请求随后完成也不写", async () => {
  const r = recorder();
  const res = createAsyncResource({ value: "data" });

  let finish;
  const p = res.load(r.set, () => new Promise((resolve) => {
    finish = () => resolve("late");
  }));
  res.cancel();
  const writesBefore = r.writes.length;

  finish();
  assert.deepEqual(await p, { ok: false });
  assert.equal(r.writes.length, writesBefore);
});

// ── hooks ───────────────────────────────────────────────────────

test("hooks.start：与 loading 同一次写入（换库时清掉上一份数据、清搜索）", async () => {
  const r = recorder();
  const res = createAsyncResource({ value: "graph" });
  await res.load(r.set, async () => ({}), { start: { graph: null, search: "" } });
  assert.deepEqual(r.writes[0], { status: "loading", error: null, graph: null, search: "" });
});

test("hooks.fail：合并到 error 写入里（可覆盖 value:null）", async () => {
  const r = recorder();
  const res = createAsyncResource({ value: "entries" });
  await res.load(
    r.set,
    async () => { throw new Error("x"); },
    { fail: { entries: [], extra: 1 } },
  );
  assert.deepEqual(r.last(), { status: "error", error: "x", entries: [], extra: 1 });
});

test("hooks.done：函数形式能看到返回值，并且晚于 value 合并（可覆盖）", async () => {
  const r = recorder();
  const res = createAsyncResource({ value: "data" });
  await res.load(r.set, async () => ({ rows: [1] }), {
    done: (data) => ({ data: { ...data, config: "derived" }, other: true }),
  });
  assert.deepEqual(r.last(), {
    status: "done",
    error: null,
    data: { rows: [1], config: "derived" },
    other: true,
  });
});

test("hooks.done：对象形式原样合并", async () => {
  const r = recorder();
  const res = createAsyncResource({ value: "data" });
  await res.load(r.set, async () => 1, { done: { viewKey: "k" } });
  assert.deepEqual(r.last(), { status: "done", error: null, data: 1, viewKey: "k" });
});

// ── 自定义字段名 / 共用守卫 ─────────────────────────────────────

test("字段名可定制（connectionStore 的 connPhase/connError、syncStore 的 execStatus）", async () => {
  const r = recorder();
  const res = createAsyncResource({ status: "execStatus", error: "execError", value: "result" });
  await res.load(r.set, async () => "x");
  assert.deepEqual(r.writes[0], { execStatus: "loading", execError: null });
  assert.deepEqual(r.last(), { execStatus: "done", execError: null, result: "x" });
});

test("共用守卫：第二个资源发出请求后，第一个资源的在途响应作废", async () => {
  const shared = createRequestGuard();
  const preview = createAsyncResource({ guard: shared, status: "previewStatus", value: "plan" });
  const exec = createAsyncResource({ guard: shared, status: "execStatus", value: "result" });
  const r = recorder();

  let finishPreview;
  const p = preview.load(r.set, () => new Promise((resolve) => {
    finishPreview = () => resolve("late-plan");
  }));
  await exec.load(r.set, async () => "done");
  const writesBefore = r.writes.length;

  finishPreview();
  assert.deepEqual(await p, { ok: false });
  assert.equal(r.writes.length, writesBefore, "共用守卫：执行一开始，预览的在途响应就作废");
});

test("fetcher 合法返回 undefined：仍算成功（ok=true），不写 value 字段", async () => {
  const r = recorder();
  const res = createAsyncResource({ value: "data" });
  const out = await res.load(r.set, async () => undefined);
  assert.equal(out.ok, true);
  assert.equal(out.value, undefined);
  assert.deepEqual(r.last(), { status: "done", error: null, data: undefined });
});
