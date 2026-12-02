// ── 路由表：匹配语义与信封形状 ─────────────────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test lib/http-router.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createRouter, compilePath, HttpError, ok, fail, DEFAULT_BODY_LIMIT } = require("./http-router.cjs");

test("compilePath：字面量里的 . 不当通配；:param 编成捕获组", () => {
  const { regex, keys } = compilePath("/api/a.b/:id");
  assert.deepEqual(keys, ["id"]);
  assert.equal(regex.test("/api/a.b/xyz"), true, "a.b 必须按字面匹配");
  assert.equal(regex.test("/api/axb/xyz"), false, "点号不能变通配");
});

test("compilePath：非法参数名抛错", () => {
  assert.throws(() => compilePath("/api/:1bad"), /参数名非法/);
});

test("match：精确路径 + 方法", () => {
  const r = createRouter();
  r.route("POST", "/api/objects", async () => ({}));
  const hit = r.match("POST", "/api/objects");
  assert.ok(hit);
  assert.equal(typeof hit.handler, "function");
  assert.deepEqual(hit.params, {});
  assert.equal(r.match("GET", "/api/objects").handler, null, "方法不对 → handler 空但 pathMatched");
});

test("match：路径命中但方法不对 → pathMatched:true / handler:null", () => {
  const r = createRouter();
  r.route("POST", "/api/x", async () => ({}));
  const miss = r.match("DELETE", "/api/x");
  assert.equal(miss.pathMatched, true);
  assert.equal(miss.handler, null);
});

test("match：完全没命中 → null", () => {
  const r = createRouter();
  r.route("POST", "/api/x", async () => ({}));
  assert.equal(r.match("POST", "/api/nope"), null);
});

test("match：:param 解码进 params（含 URL 编码）", () => {
  const r = createRouter();
  r.route("POST", "/api/ai-approvals/:id", async () => ({}));
  const hit = r.match("POST", "/api/ai-approvals/ap%2D1796");
  assert.deepEqual(hit.params, { id: "ap-1796" });
});

test("match：尾随斜杠容忍（/api/x 与 /api/x/ 都命中）", () => {
  const r = createRouter();
  r.route("GET", "/api/x", async () => ({}));
  assert.ok(r.match("GET", "/api/x/"));
});

test("route：重复注册（同 method + 同 path）抛错 —— 不静默覆盖", () => {
  const r = createRouter();
  r.route("GET", "/api/x", async () => ({}));
  assert.throws(() => r.route("GET", "/api/x", async () => ({})), /重复注册/);
  // 同路径不同方法是合法的（/api/history 的 GET 与 DELETE）
  assert.doesNotThrow(() => r.route("DELETE", "/api/x", async () => ({})));
});

test("route：handler 不是函数抛错", () => {
  const r = createRouter();
  assert.throws(() => r.route("GET", "/api/x", "nope"), /不是函数/);
});

test("route：bodyLimit 缺省 8MB；显式值生效；非法值回落缺省", () => {
  const r = createRouter();
  r.route("POST", "/api/a", async () => ({}));
  r.route("POST", "/api/b", async () => ({}), { bodyLimit: 16 * 1024 * 1024 });
  r.route("POST", "/api/c", async () => ({}), { bodyLimit: -1 });
  const byPath = Object.fromEntries(r.list().map((x) => [x.path, x.bodyLimit]));
  assert.equal(byPath["/api/a"], DEFAULT_BODY_LIMIT);
  assert.equal(byPath["/api/b"], 16 * 1024 * 1024);
  assert.equal(byPath["/api/c"], DEFAULT_BODY_LIMIT, "非法上限回落到缺省，而不是 0 或 NaN");
});

test("route：raw 标记只对显式声明为 true 的路由生效", () => {
  const r = createRouter();
  r.route("GET", "/api/export", async () => ({}), { raw: true });
  r.route("POST", "/api/x", async () => ({}));
  const byPath = Object.fromEntries(r.list().map((x) => [x.path, x.raw]));
  assert.equal(byPath["/api/export"], true);
  assert.equal(byPath["/api/x"], false);
});

test("ok / fail：信封形状（fail 带可选 code）", () => {
  assert.deepEqual(ok({ a: 1 }), { ok: true, result: { a: 1 } });
  assert.deepEqual(ok("纯文本"), { ok: true, result: "纯文本" });
  assert.deepEqual(fail("坏了"), { ok: false, error: "坏了" });
  assert.deepEqual(fail(new Error("坏了"), "E_X"), { ok: false, error: "坏了", code: "E_X" });
  assert.deepEqual(fail(null), { ok: false, error: "" }, "null 不变成 'null' 字符串");
});

test("HttpError：status 与 code 原样保留", () => {
  const e = new HttpError(400, "invalid JSON", "E_BAD_JSON");
  assert.equal(e.status, 400);
  assert.equal(e.code, "E_BAD_JSON");
  assert.equal(e.message, "invalid JSON");
  assert.ok(e instanceof Error);
});
