// ── 面板参数解码 ───────────────────────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/panel-params.test.mjs
//
// 与 GUI 仓的 encodePanelParams 是一对：那边编码、这里解码，**必须 base64url**
// （普通 base64 的 `+` 会被 URLSearchParams 解成空格 → 静默丢参，实测踩过）。

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { decodeBase64UrlJson, readPanelView } = require("./panel-params.cjs");

/** 与宿主 `encodePanelParams` 同款实现（base64url + UTF-8）。 */
function encode(obj) {
  const b64 = Buffer.from(JSON.stringify(obj), "utf8").toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

test("decodeBase64UrlJson：往返（含中文）", () => {
  const params = { view: "approvals", note: "中文参数" };
  assert.deepEqual(decodeBase64UrlJson(encode(params)), params);
});

test("decodeBase64UrlJson：含 + 与 / 的内容经 base64url 后仍能解（不能走普通 base64）", () => {
  // 构造一段确定会产生 + / 的 JSON
  const obj = { pad: "\u00ff\u00fe\u00fd" };
  const urlSafe = encode(obj);
  assert.equal(/[+/]/.test(urlSafe), false, "编码结果不应含 + /");
  assert.deepEqual(decodeBase64UrlJson(urlSafe), obj);
});

test("decodeBase64UrlJson：空 / 非法 / 非对象 → null", () => {
  for (const raw of ["", null, undefined, "not-base64!!", encode([1, 2, 3]), encode("str")]) {
    assert.equal(decodeBase64UrlJson(raw), null, String(raw));
  }
});

test("readPanelView：params.view=approvals 才返回 approvals", () => {
  assert.equal(readPanelView(`?port=123&params=${encode({ view: "approvals" })}`), "approvals");
});

test("readPanelView：没有 params / view 不是 approvals / params 损坏 → null", () => {
  assert.equal(readPanelView("?port=123"), null);
  assert.equal(readPanelView(`?params=${encode({ view: "other" })}`), null);
  assert.equal(readPanelView("?params=garbage"), null);
  assert.equal(readPanelView(""), null);
});
