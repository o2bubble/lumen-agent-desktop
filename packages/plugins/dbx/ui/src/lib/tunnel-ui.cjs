// ── 连接对话框「通过 SSH 隧道（密钥文件）」区的纯逻辑（ticket 02）────────
//
// 运行: cd packages/plugins/dbx/ui && node --test --test-concurrency=1 src/lib/tunnel-ui.test.mjs
//
// 组件只负责接线：折叠区、发消息、按这里的结果渲染。这里钉住四件会**静默**出错的事：
//   ① 端口留空 → 22（不是 0，也不是 NaN 混进合法分支）
//   ② 启用时缺字段 → **逐字段**文案（合并成一句，用户不知道去改哪一格）
//   ③ `/api/connection-tunnel/set` 请求体 = server.cjs 认的那几个字段
//   ④ 选私钥文件的 `pick-open-file` 消息 —— 与 sql-file-ui.cjs 同一宿主协议，
//      唯一区别是 `filters: []`（私钥没有固定后缀）。不另造一套方言。

"use strict";

const UPLINK_SOURCE = "plugin:viewer:dbx";
const HOST_SOURCE = "plugin:host";
const RESULT_KIND = "pick-open-file-result";
const DEFAULT_SSH_PORT = 22;

/**
 * 端口输入 → 数字。空 / 空白 / 未填一律 22（spec：默认 22）。
 * 非法文本原样交给 validateTunnelForm 报错 —— 这里不猜。
 */
function defaultPort(v) {
  if (v === undefined || v === null || String(v).trim() === "") return DEFAULT_SSH_PORT;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : v;
}

/** 开关是否真的开着（null/undefined 视为没开）。 */
function isEnabledForm(form) {
  return !!(form && form.enabled === true);
}

/**
 * 校验隧道表单 → `{ 字段: 错误文案 }`，合法返回 `{}`。
 *
 * **只在启用时校验**（没启用时表单作废，不拦保存）。逐字段返回，组件把每条
 * 文案挂到对应输入框下面；合并成一句会让用户不知道去改哪一格。
 */
function validateTunnelForm(form) {
  const f = form || {};
  const errs = {};
  const host = String(f.host ?? "").trim();
  if (!host) errs.host = "请填写 SSH 主机";

  const rawPort = f.port === undefined || f.port === null ? "" : String(f.port).trim();
  if (rawPort !== "") {
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errs.port = "端口必须是 1–65535 的整数";
    }
  }

  if (!String(f.user ?? "").trim()) errs.user = "请填写用户名";
  if (!String(f.keyPath ?? "").trim()) errs.keyPath = "请选择私钥文件";
  return errs;
}

/**
 * 启用的表单 → `/api/connection-tunnel/set` 请求体。
 * 形状与 server.cjs 的读取逐字段对应；keyPath 的绝对路径/存在性由后端复核。
 */
function toSetPayload(connectionId, form) {
  const f = form || {};
  return {
    connectionId: String(connectionId ?? ""),
    host: String(f.host ?? "").trim(),
    port: defaultPort(f.port),
    user: String(f.user ?? "").trim(),
    keyPath: String(f.keyPath ?? "").trim(),
  };
}

let seq = 0;

/** 上行消息：选私钥文件。filters 留空 = 所有文件（私钥常无后缀）。 */
function buildPickFileRequest({ requestId } = {}) {
  seq += 1;
  return {
    source: UPLINK_SOURCE,
    kind: "pick-open-file",
    payload: {
      requestId: requestId != null ? String(requestId) : `tunnel-${Date.now().toString(36)}-${seq}`,
      filters: [],
    },
  };
}

/**
 * 解析宿主回推。source + kind + requestId 三者全对才算（缺一不可），
 * 否则返回 null。`path:null` = 用户取消 —— 这是有效结果，不是 null 返回。
 */
function parsePickFileResult(msgOrEvent, requestId) {
  const d = msgOrEvent && typeof msgOrEvent === "object" && "data" in msgOrEvent && !("source" in msgOrEvent)
    ? msgOrEvent.data
    : msgOrEvent;
  if (!d || typeof d !== "object") return null;
  if (d.source !== HOST_SOURCE) return null;
  if (d.kind !== RESULT_KIND) return null;
  const p = d.payload;
  if (!p || typeof p !== "object") return null;
  if (String(p.requestId ?? "") !== String(requestId ?? "")) return null;
  return { path: typeof p.path === "string" && p.path.trim() ? p.path : null };
}

/**
 * 两步保存的**最终**反馈。连接那一步失败不归这里（直接抛错）。
 *
 *   tunnel:false        → 只加了连接
 *   tunnel:true, 无错    → 隧道也设上了
 *   tunnel:true, 有错    → **必须**说清「连接已添加」+「隧道设置失败：<原因>」，
 *                         且绝不能出现「隧道已启用」——否则用户以为隧道生效了。
 */
function saveOutcome({ tunnel, tunnelError } = {}) {
  if (!tunnel) return { ok: true, message: "已添加连接。" };
  if (tunnelError) {
    return { ok: false, message: `已添加连接，但隧道设置失败：${tunnelError}（连接本身可用，走的是直连）` };
  }
  return { ok: true, message: "已添加连接，隧道已启用。" };
}

module.exports = {
  DEFAULT_SSH_PORT,
  defaultPort,
  isEnabledForm,
  validateTunnelForm,
  toSetPayload,
  buildPickFileRequest,
  parsePickFileResult,
  saveOutcome,
};
