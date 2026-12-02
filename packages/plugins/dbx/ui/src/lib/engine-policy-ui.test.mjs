// ── 引擎访问策略 UI 的纯逻辑测试（ticket 03）─────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test --test-concurrency=1 src/lib/engine-policy-ui.test.mjs
//
// 这里只钉三件事，都是「界面说错话 / 发错请求」会静默出错的地方：
//   · 四档的文案齐全且互不相同（缺一档界面就少一个选项）
//   · payload 形状 = 后端 PUT 认得的那一个字段
//   · 校验结果与后端同口径（不是前端自己一套方言）

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  LEVELS,
  LEVEL_OPTIONS,
  RELATION_HINT,
  RESTART_HINT,
  validateLevel,
  toPutPayload,
  normalizeFromGet,
} = require("./engine-policy-ui.cjs");

test("LEVELS 四档、顺序从紧到松", () => {
  assert.deepEqual(LEVELS, ["none", "read", "write", "full"]);
});

test("每个档位都有非空 label 与说明，且说明互不相同", () => {
  assert.equal(LEVEL_OPTIONS.length, LEVELS.length);
  assert.deepEqual(LEVEL_OPTIONS.map((o) => o.value), LEVELS);
  for (const o of LEVEL_OPTIONS) {
    assert.ok(o.label && o.label.trim(), `${o.value} 缺 label`);
    assert.ok(o.description && o.description.trim(), `${o.value} 缺 description`);
  }
  const descs = new Set(LEVEL_OPTIONS.map((o) => o.description));
  assert.equal(descs.size, LEVELS.length, "两档用了同一句说明，用户分不清");
});

test("两层关系说明同时提到「引擎」与「审批」，且说明引擎档位是上限", () => {
  assert.match(RELATION_HINT, /引擎/);
  assert.match(RELATION_HINT, /审批/);
  assert.match(RELATION_HINT, /上限/);
});

test("重启提示明说会打断正在跑的查询", () => {
  assert.match(RESTART_HINT, /重启/);
  assert.match(RESTART_HINT, /打断/);
});

test("validateLevel 与后端同口径", () => {
  for (const l of LEVELS) assert.equal(validateLevel(l), true);
  for (const bad of ["admin", "", null, undefined, "FULL", 1]) assert.equal(validateLevel(bad), false, String(bad));
});

test("toPutPayload：合法档位 → { defaultAccess }，非法抛错", () => {
  assert.deepEqual(toPutPayload("read"), { defaultAccess: "read" });
  assert.deepEqual(toPutPayload("full"), { defaultAccess: "full" });
  assert.throws(() => toPutPayload("root"), /defaultAccess/);
});

test("normalizeFromGet：认 {result:{...}} 与扁平两种信封，非法档位回落 full", () => {
  assert.deepEqual(
    normalizeFromGet({ result: { defaultAccess: "read", pluginPolicy: { read: "allow", write: "allow", danger: "ask" } } }),
    { defaultAccess: "read", pluginPolicy: { read: "allow", write: "allow", danger: "ask" } },
  );
  // api/client 已经剥过 result 的扁平形状也要认
  assert.deepEqual(
    normalizeFromGet({ defaultAccess: "none", pluginPolicy: { read: "ask", write: "ask", danger: "ask" } }),
    { defaultAccess: "none", pluginPolicy: { read: "ask", write: "ask", danger: "ask" } },
  );
  assert.equal(normalizeFromGet({ result: { defaultAccess: "bogus" } }).defaultAccess, "full");
  assert.equal(normalizeFromGet(null).defaultAccess, "full");
  assert.equal(normalizeFromGet({}).pluginPolicy, null, "没有插件策略就置 null，不要编一份默认出来");
});
