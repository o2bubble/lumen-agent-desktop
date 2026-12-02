// ── 连接对话框「SSH 隧道」区的纯逻辑测试（ticket 02，spec 阶段 4）────
//
// 运行: cd packages/plugins/dbx/ui && node --test --test-concurrency=1 src/lib/tunnel-ui.test.mjs
//
// 钉四件会静默出错的事：
//   · 端口留空 → 22（而不是 0 / NaN 被当成「合法」）
//   · 启用时缺字段 → **逐字段**文案（合并成一句，用户不知道去改哪格）
//   · /api/connection-tunnel/set 的请求体 = 后端认的那几个字段
//   · 选私钥的 pick-open-file 上行/下行形状与 sql-file-ui 同口径（filters 留空）

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  defaultPort,
  validateTunnelForm,
  toSetPayload,
  buildPickFileRequest,
  parsePickFileResult,
  isEnabledForm,
  saveOutcome,
} = require("./tunnel-ui.cjs");

// ── defaultPort ────────────────────────────────────────────────
test("defaultPort：空串 / 空白 / undefined → 22", () => {
  assert.equal(defaultPort(""), 22);
  assert.equal(defaultPort("   "), 22);
  assert.equal(defaultPort(undefined), 22);
  assert.equal(defaultPort(null), 22);
});

test("defaultPort：给了数字（或数字串）原样转成整数", () => {
  assert.equal(defaultPort("2200"), 2200);
  assert.equal(defaultPort(2222), 2222);
});

// ── validateTunnelForm ────────────────────────────────────────
const valid = () => ({ host: "10.0.0.5", port: "22", user: "deploy", keyPath: "C:/keys/id_ed25519" });

test("合法表单 → 无错误", () => {
  assert.deepEqual(validateTunnelForm(valid()), {});
});

test("端口留空是合法的（= 22），不被当成错误", () => {
  assert.deepEqual(validateTunnelForm({ ...valid(), port: "" }), {});
});

test("启用但缺字段 → 每个字段各有自己的错误（逐字段，不合并）", () => {
  const errs = validateTunnelForm({ host: "", port: "", user: "", keyPath: "" });
  assert.equal(errs.host, "请填写 SSH 主机");
  assert.equal(errs.user, "请填写用户名");
  assert.equal(errs.keyPath, "请选择私钥文件");
  // 端口留空合法 → 没有端口错误
  assert.equal(errs.port, undefined);
});

test("端口非法（非数字 / 越界）→ 端口自己的错误", () => {
  assert.ok(validateTunnelForm({ ...valid(), port: "abc" }).port);
  assert.ok(validateTunnelForm({ ...valid(), port: "70000" }).port);
  assert.ok(validateTunnelForm({ ...valid(), port: "0" }).port);
});

// ── toSetPayload ─────────────────────────────────────────────
test("toSetPayload：形状 = 后端 /api/connection-tunnel/set 认的字段，端口按数字发", () => {
  assert.deepEqual(toSetPayload("c-1", valid()), {
    connectionId: "c-1",
    host: "10.0.0.5",
    port: 22,
    user: "deploy",
    keyPath: "C:/keys/id_ed25519",
  });
});

test("toSetPayload：host/user/keyPath 去首尾空白", () => {
  const p = toSetPayload("c-1", { host: " h ", port: "2200", user: " u ", keyPath: " /k " });
  assert.equal(p.host, "h");
  assert.equal(p.user, "u");
  assert.equal(p.keyPath, "/k");
  assert.equal(p.port, 2200);
});

// ── pick-open-file ──────────────────────────────────────────
test("buildPickFileRequest：filters 留空（私钥无固定后缀）", () => {
  const req = buildPickFileRequest({ requestId: "r1" });
  assert.equal(req.source, "plugin:viewer:dbx");
  assert.equal(req.kind, "pick-open-file");
  assert.equal(req.payload.requestId, "r1");
  assert.deepEqual(req.payload.filters, []);
});

test("parsePickFileResult：匹配 → { path }；取消（null）→ { path:null }", () => {
  const ok = { source: "plugin:host", kind: "pick-open-file-result", payload: { requestId: "r1", path: "C:/k" } };
  assert.deepEqual(parsePickFileResult(ok, "r1"), { path: "C:/k" });
  const cancel = { source: "plugin:host", kind: "pick-open-file-result", payload: { requestId: "r1", path: null } };
  assert.deepEqual(parsePickFileResult(cancel, "r1"), { path: null });
});

test("parsePickFileResult：requestId 不符 / 别的 kind → null（旧请求的回推不能吃掉）", () => {
  const other = { source: "plugin:host", kind: "pick-open-file-result", payload: { requestId: "r0", path: "C:/k" } };
  assert.equal(parsePickFileResult(other, "r1"), null);
  const wrongKind = { source: "plugin:host", kind: "something-else", payload: { requestId: "r1", path: "C:/k" } };
  assert.equal(parsePickFileResult(wrongKind, "r1"), null);
});

test("parsePickFileResult：也接受 MessageEvent 包装", () => {
  const ev = { data: { source: "plugin:host", kind: "pick-open-file-result", payload: { requestId: "r1", path: "C:/k" } } };
  assert.deepEqual(parsePickFileResult(ev, "r1"), { path: "C:/k" });
});

// ── 保存流程的两步结果 ───────────────────────────────────────
test("isEnabledForm：开关开着才算启用", () => {
  assert.equal(isEnabledForm({ enabled: true }), true);
  assert.equal(isEnabledForm({ enabled: false }), false);
  assert.equal(isEnabledForm(null), false);
});

test("saveOutcome：只启用、没隧道 → 单条成功", () => {
  const o = saveOutcome({ tunnel: false });
  assert.deepEqual(o, { ok: true, message: "已添加连接。" });
});

test("saveOutcome：连接 + 隧道都成功 → 提示隧道已启用", () => {
  const o = saveOutcome({ tunnel: true, tunnelError: null });
  assert.equal(o.ok, true);
  assert.match(o.message, /隧道已启用/);
});

test("saveOutcome：连接成功但隧道失败 → ok:false，且同时说「已添加连接」和「隧道设置失败：<原因>」", () => {
  const o = saveOutcome({ tunnel: true, tunnelError: "私钥文件不存在：C:/nope" });
  assert.equal(o.ok, false);
  assert.match(o.message, /已添加连接/);
  assert.match(o.message, /隧道设置失败：私钥文件不存在：C:\/nope/);
  // 绝不能出现「隧道已启用」
  assert.doesNotMatch(o.message, /隧道已启用/);
});
