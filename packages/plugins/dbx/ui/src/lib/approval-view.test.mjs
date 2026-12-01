// ── AI 审批弹窗的展示逻辑（纯函数，零依赖）──────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/*.test.mjs
//
// 断言全部按 spec / 票据 04 写：
//   · 倒计时由 expiresAt 算，**已过期钳到 0**（负数显示成「-3 秒」会让用户
//     误以为还有时间，而服务端此刻早已按拒绝处理）
//   · 超过 1 分钟用「分:秒」格式
//   · 按连接分组、组内先快到期的
//   · 空列表 → 空数组（调用方据此显示引导文案）
//   · 动作 → 按钮文案，未知动作原样回显（不静默吞掉）

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { remainingMs, formatRemaining, groupPending, actionLabel } = require("./approval-view.cjs");

const at = (s) => new Date(s).getTime();

// ── remainingMs ──

test("倒计时 = expiresAt - now", () => {
  const item = { expiresAt: at("2026-12-01T00:00:10Z") };
  assert.equal(remainingMs(item, at("2026-12-01T00:00:04Z")), 6000);
});

test("已过期：负数钳到 0", () => {
  const item = { expiresAt: at("2026-12-01T00:00:10Z") };
  assert.equal(remainingMs(item, at("2026-12-01T00:00:13Z")), 0);
});

test("服务端给了 remainingMs 也以 expiresAt 为准（两者冲突时算出来的更可信）", () => {
  const item = { expiresAt: at("2026-12-01T00:00:10Z"), remainingMs: 99999 };
  assert.equal(remainingMs(item, at("2026-12-01T00:00:08Z")), 2000);
});

test("expiresAt 缺失/非法：回落到 remainingMs；两者都没有 → 0", () => {
  assert.equal(remainingMs({ remainingMs: 4200 }, 0), 4200);
  assert.equal(remainingMs({ expiresAt: "不是时间", remainingMs: 4200 }, 0), 4200);
  assert.equal(remainingMs({}, 0), 0);
  assert.equal(remainingMs({ remainingMs: -5 }, 0), 0);
});

// ── formatRemaining ──

test("不足 1 分钟：只显示秒", () => {
  assert.equal(formatRemaining(0), "0 秒");
  assert.equal(formatRemaining(999), "0 秒");
  assert.equal(formatRemaining(1000), "1 秒");
  assert.equal(formatRemaining(59000), "59 秒");
});

test("超过 1 分钟：「N 分 M 秒」", () => {
  assert.equal(formatRemaining(60000), "1 分 00 秒");
  assert.equal(formatRemaining(65000), "1 分 05 秒");
  assert.equal(formatRemaining(125000), "2 分 05 秒");
});

test("负数也按 0 处理（与 remainingMs 的钳制同口径）", () => {
  assert.equal(formatRemaining(-5000), "0 秒");
});

// ── groupPending ──

const mk = (id, connectionId, connectionName, expiresAt, extra = {}) => ({
  id,
  tool: "dbx_query",
  connectionId,
  connectionName,
  database: "app",
  detail: `SELECT ${id}`,
  createdAt: at("2026-12-01T00:00:00Z"),
  expiresAt: at(expiresAt),
  ...extra,
});

test("空列表 → 空数组", () => {
  assert.deepEqual(groupPending([]), []);
  assert.deepEqual(groupPending(undefined), []);
});

test("按连接分组：一个连接一个组，组里装它自己的项", () => {
  const items = [mk("a", "c1", "本地", "2026-12-01T00:00:20Z"), mk("b", "c2", "生产", "2026-12-01T00:00:30Z")];
  const groups = groupPending(items);
  assert.equal(groups.length, 2);
  const byId = Object.fromEntries(groups.map((g) => [g.connectionId, g]));
  assert.equal(byId.c1.connectionName, "本地");
  assert.deepEqual(byId.c1.items.map((i) => i.id), ["a"]);
  assert.deepEqual(byId.c2.items.map((i) => i.id), ["b"]);
});

test("组内按到期时间升序（先到期的在前）", () => {
  const items = [
    mk("late", "c1", "本地", "2026-12-01T00:00:40Z"),
    mk("soon", "c1", "本地", "2026-12-01T00:00:10Z"),
    mk("mid", "c1", "本地", "2026-12-01T00:00:25Z"),
  ];
  const [g] = groupPending(items);
  assert.deepEqual(g.items.map((i) => i.id), ["soon", "mid", "late"]);
});

test("组之间也按各自最早到期排序", () => {
  const items = [
    mk("a1", "cA", "A", "2026-12-01T00:00:40Z"),
    mk("a2", "cA", "A", "2026-12-01T00:00:50Z"),
    mk("b1", "cB", "B", "2026-12-01T00:00:05Z"),
  ];
  const groups = groupPending(items);
  assert.deepEqual(groups.map((g) => g.connectionId), ["cB", "cA"]);
});

test("同一连接缺 connectionName 时回落到 connectionId 作组名", () => {
  const [g] = groupPending([mk("a", "c1", undefined, "2026-12-01T00:00:10Z")]);
  assert.equal(g.connectionName, "c1");
});

test("不改动入参（分组是纯函数）", () => {
  const input = [
    mk("late", "c1", "本地", "2026-12-01T00:00:40Z"),
    mk("soon", "c1", "本地", "2026-12-01T00:00:10Z"),
  ];
  const before = input.map((i) => i.id);
  groupPending(input);
  assert.deepEqual(input.map((i) => i.id), before);
});

// ── actionLabel ──

test("三个动作各有中文按钮文案", () => {
  assert.equal(actionLabel("allow_once"), "允许一次");
  assert.equal(actionLabel("allow_always"), "总是允许");
  assert.equal(actionLabel("deny"), "拒绝");
});

test("未知动作原样回显，不吞", () => {
  assert.equal(actionLabel("weird"), "weird");
});
