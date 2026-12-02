// ── SSH 隧道配置：形状构造 / 校验 / 合并（纯逻辑）──
//
// spec `.scratch/dbx-stage4/spec.md`「隧道配置存在哪、怎么写」「端点」。
//
// 运行: cd packages/plugins/dbx && node --test lib/tunnel-config.test.mjs
//
// 三个函数的边界：
//   · buildTransportLayer —— 造一条引擎认的 ssh 层；id 来自注入的随机源
//   · validateTunnelInput —— 输入校验；keyPath 的「存在且是文件」由调用方注入
//   · applyTunnelToConfig —— 只替换 transport_layers，其余键**原样保留**

import { test } from "node:test";
import assert from "node:assert/strict";
import tunnel from "./tunnel-config.cjs";

const { buildTransportLayer, validateTunnelInput, applyTunnelToConfig } = tunnel;

/** 固定随机源：断言 id、也证明「不读时间」。 */
const fixedRandom = (hex) => (n) => {
  assert.equal(n, 6, "随机源要的是 6 字节（12 hex）");
  return hex;
};

// ── buildTransportLayer ────────────────────────────────────────

test("buildTransportLayer：形状与引擎样本逐字段一致", () => {
  const layer = buildTransportLayer(
    { host: "10.0.0.5", port: 2222, user: "deploy", keyPath: "C:/Users/u/.ssh/id_ed25519" },
    { randomHex: fixedRandom("a1b2c3d4e5f6") },
  );
  assert.deepEqual(layer, {
    type: "ssh",
    id: "ssh-a1b2c3d4e5f6",
    name: "",
    enabled: true,
    host: "10.0.0.5",
    port: 2222,
    user: "deploy",
    password: "",
    key_path: "C:/Users/u/.ssh/id_ed25519",
    key_passphrase: "",
    connect_timeout_secs: 10,
    expose_lan: false,
    use_ssh_agent: false,
  });
});

test("buildTransportLayer：两次调用 id 不同（随机源真的被用上）", () => {
  const input = { host: "h", port: 22, user: "u", keyPath: "/k" };
  let i = 0;
  const seq = [fixedRandom("000000000001"), fixedRandom("000000000002")];
  const opts = { randomHex: () => seq[i++](6) };
  assert.notEqual(
    buildTransportLayer(input, opts).id,
    buildTransportLayer(input, opts).id,
  );
});

test("buildTransportLayer：没给随机源就用 crypto.randomBytes，且 id 形如 ssh-<12hex>", () => {
  const layer = buildTransportLayer({ host: "h", port: 22, user: "u", keyPath: "/k" });
  assert.match(layer.id, /^ssh-[0-9a-f]{12}$/);
});

// ── validateTunnelInput ─────────────────────────────────────────

const good = { host: "10.0.0.5", port: 22, user: "deploy", keyPath: "C:/k/id_ed25519", exists: true, isFile: true };

test("validateTunnelInput：合法输入返回 null", () => {
  assert.equal(validateTunnelInput(good), null);
});

test("validateTunnelInput：host 为空被拒", () => {
  assert.match(validateTunnelInput({ ...good, host: "  " }), /host/);
});

test("validateTunnelInput：port 越界/非整数被拒，边界 1 与 65535 通过", () => {
  assert.match(validateTunnelInput({ ...good, port: 0 }), /port/);
  assert.match(validateTunnelInput({ ...good, port: 65536 }), /port/);
  assert.match(validateTunnelInput({ ...good, port: 22.5 }), /port/);
  assert.match(validateTunnelInput({ ...good, port: "22" }), /port/);
  assert.equal(validateTunnelInput({ ...good, port: 1 }), null);
  assert.equal(validateTunnelInput({ ...good, port: 65535 }), null);
});

test("validateTunnelInput：user 为空被拒", () => {
  assert.match(validateTunnelInput({ ...good, user: "" }), /user/);
});

test("validateTunnelInput：keyPath 相对路径被拒（不给存在性就判）", () => {
  assert.match(validateTunnelInput({ ...good, keyPath: ".ssh/id_ed25519", exists: false }), /绝对路径/);
});

test("validateTunnelInput：keyPath 不存在 / 不是文件被拒", () => {
  assert.match(validateTunnelInput({ ...good, exists: false }), /不存在/);
  assert.match(validateTunnelInput({ ...good, exists: true, isFile: false }), /文件/);
});

test("validateTunnelInput：keyPath 为空被拒", () => {
  assert.match(validateTunnelInput({ ...good, keyPath: "  ", exists: false }), /keyPath/);
});

// ── applyTunnelToConfig ────────────────────────────────────────

/**
 * 带「未来字段」的 fixture —— 引擎自己维护的字段，插件**一个都不许动**。
 * 刻意用了嵌套对象、数组、null、布尔，覆盖「逐键复制有没有丢东西」。
 */
const FUTURE_CONFIG = {
  id: "c1",
  name: "prod",
  db_type: "mysql",
  ssl: false,
  save_password: true,
  nested: { a: [1, { b: null }], c: "x" },
  future_field_v9: { unknown: [true, "keep-me"] },
};

test("applyTunnelToConfig：只改 transport_layers，其余键的值与顺序**逐字节**不变", () => {
  const layer = buildTransportLayer(
    { host: "h", port: 22, user: "u", keyPath: "/k" },
    { randomHex: fixedRandom("0123456789ab") },
  );
  const out = applyTunnelToConfig(JSON.stringify(FUTURE_CONFIG), layer);
  // 逐字节：前缀 = 除了 transport_layers 之外的整段，原样出现
  assert.ok(out.startsWith(JSON.stringify(FUTURE_CONFIG).slice(0, -1)), "原配置的每个键都必须逐字节保留");
  assert.ok(
    out.endsWith(`,"transport_layers":${JSON.stringify([layer])}}`),
    "transport_layers 追加在末尾",
  );
  // 用 parse 再确认一遍语义（不靠字符串巧合）
  const parsed = JSON.parse(out);
  assert.deepEqual(
    { ...parsed, transport_layers: undefined },
    { ...FUTURE_CONFIG, transport_layers: undefined },
  );
  assert.deepEqual(parsed.transport_layers, [layer]);
});

test("applyTunnelToConfig：已有 transport_layers 被整体替换，其它字段仍不动", () => {
  const existing = { ...FUTURE_CONFIG, transport_layers: [{ type: "proxy", id: "old" }] };
  const layer = buildTransportLayer(
    { host: "h", port: 22, user: "u", keyPath: "/k" },
    { randomHex: fixedRandom("aaaaaaaaaaaa") },
  );
  const parsed = JSON.parse(applyTunnelToConfig(JSON.stringify(existing), layer));
  assert.deepEqual(parsed.transport_layers, [layer], "整体替换，不是追加");
  assert.deepEqual(parsed.future_field_v9, FUTURE_CONFIG.future_field_v9);
});

test("applyTunnelToConfig：layer 为 null 时清空成 []", () => {
  const existing = { ...FUTURE_CONFIG, transport_layers: [{ type: "ssh", id: "x" }] };
  const out = applyTunnelToConfig(JSON.stringify(existing), null);
  assert.deepEqual(JSON.parse(out).transport_layers, []);
  assert.ok(out.includes(`"transport_layers":[]`));
});

test("applyTunnelToConfig：原文里没有 transport_layers 时不凭空造（除非给 layer）", () => {
  const out = applyTunnelToConfig(JSON.stringify(FUTURE_CONFIG), null);
  assert.ok(!out.includes("transport_layers"), "null 且原来没有 → 不新增键");
});

test("applyTunnelToConfig：坏 JSON 抛明确错误", () => {
  assert.throws(() => applyTunnelToConfig("{not json", null), /config_json 不是合法 JSON/);
  assert.throws(() => applyTunnelToConfig("null", null), /config_json 不是对象/);
  assert.throws(() => applyTunnelToConfig("[1,2]", null), /config_json 不是对象/);
});
