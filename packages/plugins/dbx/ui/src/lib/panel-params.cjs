// ── 面板参数解码（宿主 → 插件面板）────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/panel-params.test.mjs
//
// 宿主用 `?params=<base64url(JSON)>` 把"打开这个面板要干什么"传进来
// （见 GUI 仓 `encodePanelParams` —— 那里用 base64**url**，因为普通 base64 的
// `+` 会被 URLSearchParams 解成空格，静默丢参）。
//
// 本仓用它区分「数据库工作台」与「AI 审批」两个面板 —— 两者共用同一份
// dist/index.html，只靠 params.view 分流，避免多一个 Vite 入口。

"use strict";

/** base64url → 普通 base64（补回 padding），再 JSON.parse。任何异常返回 null。 */
function decodeBase64UrlJson(s) {
  if (typeof s !== "string" || s === "") return null;
  let std = s.replace(/-/g, "+").replace(/_/g, "/");
  while (std.length % 4) std += "=";
  try {
    const bin = atob(std);
    // atob 给的是 latin1 字节串 —— 先按字节还原 UTF-8，否则中文键值会乱码
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    const text = new TextDecoder("utf-8").decode(bytes);
    const obj = JSON.parse(text);
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

/** 从面板 URL query 里读视图名（`view` 参数）；读不出/非法 → null。 */
function readPanelView(search) {
  const qs = String(search ?? "");
  const p = new URLSearchParams(qs);
  const raw = p.get("params");
  const obj = decodeBase64UrlJson(raw);
  const view = obj && typeof obj.view === "string" ? obj.view : "";
  return view === "approvals" ? "approvals" : null;
}

module.exports = { decodeBase64UrlJson, readPanelView };
