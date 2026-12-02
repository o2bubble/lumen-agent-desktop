// ── 引擎访问策略的纯逻辑测试（ticket 03）─────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test --test-concurrency=1 lib/engine-policy.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  LEVELS,
  defaultAccessPolicy,
  validateLevel,
  readDefaultAccess,
  withDefaultAccess,
  planInitialPolicy,
} = require("./engine-policy.cjs");

// ── 四档校验 ──

test("LEVELS 是 none/read/write/full 四档", () => {
  assert.deepEqual(LEVELS, ["none", "read", "write", "full"]);
});

test("validateLevel 只认四档字符串", () => {
  for (const l of LEVELS) assert.equal(validateLevel(l), true, l);
  for (const bad of ["admin", "", "FULL", " read", null, undefined, 0, {}, ["read"]]) {
    assert.equal(validateLevel(bad), false, JSON.stringify(bad));
  }
});

// ── 默认对象 ──

test("defaultAccessPolicy 是 full 且每次返回新对象", () => {
  const a = defaultAccessPolicy();
  assert.equal(a.defaultAccess, "full");
  assert.equal(a.version, 2);
  assert.equal(a.visibility, "all");
  assert.deepEqual(a.rules, []);
  assert.equal(a.pluginToolsMode, "auto");
  const b = defaultAccessPolicy();
  assert.notEqual(a, b, "不能共享引用：调用方会往里塞值");
  a.defaultAccess = "read";
  assert.equal(b.defaultAccess, "full", "改一份不能影响另一份");
});

// ── 读取当前档位 ──

test("readDefaultAccess：正常策略取 defaultAccess", () => {
  const json = JSON.stringify({
    mcp_access_policy: { version: 2, defaultAccess: "read", visibility: "all", rules: [], pluginToolsMode: "auto" },
  });
  assert.equal(readDefaultAccess(json), "read");
});

test("readDefaultAccess：坏 JSON / 空 → full", () => {
  assert.equal(readDefaultAccess("{not json"), "full");
  assert.equal(readDefaultAccess(""), "full");
  assert.equal(readDefaultAccess(null), "full");
  assert.equal(readDefaultAccess(undefined), "full");
  assert.equal(readDefaultAccess("[]"), "full");
});

test("readDefaultAccess：缺 mcp_access_policy / 缺 defaultAccess / 档位非法 → full", () => {
  assert.equal(readDefaultAccess(JSON.stringify({ other: 1 })), "full");
  assert.equal(readDefaultAccess(JSON.stringify({ mcp_access_policy: { version: 2 } })), "full");
  assert.equal(
    readDefaultAccess(JSON.stringify({ mcp_access_policy: { defaultAccess: "root" } })),
    "full",
    "库里被外部写坏的档位不能原样透出给界面",
  );
  assert.equal(readDefaultAccess(JSON.stringify({ mcp_access_policy: null })), "full");
});

// ── 写回：只改 defaultAccess ──

test("withDefaultAccess：已有策略 → 只改 defaultAccess，policy 其它字段保持", () => {
  const json = JSON.stringify({
    mcp_access_policy: {
      version: 2,
      defaultAccess: "full",
      visibility: "whitelist",
      rules: [{ kind: "table", pattern: "t.*", access: "read" }],
      pluginToolsMode: "manual",
    },
  });
  const out = JSON.parse(withDefaultAccess(json, "read"));
  assert.deepEqual(out.mcp_access_policy, {
    version: 2,
    defaultAccess: "read",
    visibility: "whitelist",
    rules: [{ kind: "table", pattern: "t.*", access: "read" }],
    pluginToolsMode: "manual",
  });
});

test("withDefaultAccess：settings_json 的其它顶层键原样保留（含未知未来字段）", () => {
  const json = JSON.stringify({
    mcp_access_policy: { version: 2, defaultAccess: "full", visibility: "all", rules: [], pluginToolsMode: "auto" },
    theme: "dark",
    future_key: { nested: [1, 2, 3] },
  });
  const out = JSON.parse(withDefaultAccess(json, "none"));
  assert.deepEqual(out, {
    mcp_access_policy: { version: 2, defaultAccess: "none", visibility: "all", rules: [], pluginToolsMode: "auto" },
    theme: "dark",
    future_key: { nested: [1, 2, 3] },
  });
});

test("withDefaultAccess：原本没有 mcp_access_policy → 用与 ensureWritePolicy 同一份默认对象补全", () => {
  const out = JSON.parse(withDefaultAccess(JSON.stringify({ theme: "dark" }), "read"));
  assert.deepEqual(out.mcp_access_policy, { ...defaultAccessPolicy(), defaultAccess: "read" });
  assert.equal(out.theme, "dark", "其它键不能丢");
});

test("withDefaultAccess：空/坏 JSON → 补全默认对象（不抛）", () => {
  for (const bad of ["", "{not json", "null", "[]"]) {
    const out = JSON.parse(withDefaultAccess(bad, "write"));
    assert.deepEqual(out.mcp_access_policy, { ...defaultAccessPolicy(), defaultAccess: "write" }, bad);
  }
});

test("withDefaultAccess：非法档位抛 TypeError，不产出任何 JSON", () => {
  for (const bad of ["admin", "", "FULL", undefined, null]) {
    assert.throws(() => withDefaultAccess(JSON.stringify({}), bad), TypeError, String(bad));
  }
});

test("withDefaultAccess 的结果能被 readDefaultAccess 读回（往返）", () => {
  const base = JSON.stringify({ mcp_access_policy: defaultAccessPolicy() });
  for (const l of LEVELS) {
    assert.equal(readDefaultAccess(withDefaultAccess(base, l)), l, l);
  }
});

// ── planInitialPolicy：首启补策略的决策 ──

test("planInitialPolicy：已有 mcp_access_policy → 不写，原文返回（尊重用户档位）", () => {
  const json = JSON.stringify({
    mcp_access_policy: { ...defaultAccessPolicy(), defaultAccess: "read" },
    theme: "dark",
  });
  const plan = planInitialPolicy(json);
  assert.equal(plan.write, false);
  assert.equal(plan.settingsJson, json);
});

test("planInitialPolicy：没有策略 → 写，且**保留其它顶层键**（曾把整份 settings 覆盖掉）", () => {
  const json = JSON.stringify({
    theme: "dark",
    future_key: { nested: [1, 2, 3] },
  });
  const plan = planInitialPolicy(json);
  assert.equal(plan.write, true);
  const out = JSON.parse(plan.settingsJson);
  assert.deepEqual(out.mcp_access_policy, defaultAccessPolicy());
  assert.equal(out.theme, "dark", "引擎维护的其它键不能丢");
  assert.deepEqual(out.future_key, { nested: [1, 2, 3] });
});

test("planInitialPolicy：null / 坏 JSON → 写默认 full（坏文本无法保留）", () => {
  for (const raw of [null, undefined, "", "{broken"]) {
    const plan = planInitialPolicy(raw);
    assert.equal(plan.write, true, String(raw));
    assert.equal(readDefaultAccess(plan.settingsJson), "full", String(raw));
  }
});
