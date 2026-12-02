"use strict";
// 「打开 .sql …」的纯逻辑（无 React、无 IO），测试见 sql-file-ui.test.mjs。
//
// 组件只做接线：发消息、挂监听、按状态渲染。这里钉住三件容易漂移的事：
//   ① 上行消息形状（宿主协议 `pick-open-file`，见 apps/gui/src/services/pluginPanelBridge.tsx）
//   ② 下行结果的匹配条件（source + kind + requestId 三者全对，缺一不可）
//   ③ 超时状态机 —— 老版本宿主根本不会回推，按钮必须自己恢复，否则「点了没反应」。
//
// 超时文案里带版本号：宿主是「不认这个 kind 就静默丢弃」，用户看不出区别，
// 只能靠这句话告诉他去升级。

const UPLINK_SOURCE = "plugin:viewer:dbx";
const HOST_SOURCE = "plugin:host";
const RESULT_KIND = "pick-open-file-result";

/** 60s —— 用户可能在原生文件对话框里翻很久；太短会把「慢」错报成「不支持」。 */
const PICK_TIMEOUT_MS = 60_000;
const TIMEOUT_MESSAGE = "当前 GUI 版本不支持选文件（需要 2026.12.01.1 及以上）";

let seq = 0;

/** 生成 requestId。浏览器里带时间戳+序号，够避开并发点两次的碰撞。 */
function newRequestId() {
  seq += 1;
  return `sqlfile-${Date.now().toString(36)}-${seq}`;
}

/** 上行消息（由调用方 postMessage 出去）。`plugin` 参数保留给未来多面板区分，不用。 */
function buildPickFileRequest({ requestId, plugin } = {}) {
  return {
    source: UPLINK_SOURCE,
    kind: "pick-open-file",
    payload: {
      requestId: String(requestId ?? ""),
      filters: [{ name: "SQL 文件", extensions: ["sql"] }],
    },
  };
}

/**
 * 解析宿主回推的消息。不匹配返回 null（调用方忽略）。
 * `event` 或 `event.data` 都可以传 —— 组件在 message 监听里拿到的是 event。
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
  // 明确的 null = 用户取消；字符串 = 选中的路径。其它类型按取消处理（不猜）
  return { path: typeof p.path === "string" ? p.path : null };
}

/**
 * 一次「选文件」的状态机。promise 只会 resolve 一次，取值三种：
 *   `{ path }` / `{ path: null }`（取消） / `{ timeout: true }` / `{ cancelled: true }`（组件卸载）
 */
function createPickFileWaiter({ timeoutMs = PICK_TIMEOUT_MS, requestId } = {}) {
  const id = requestId ?? newRequestId();
  let settled = false;
  let resolveFn;
  const promise = new Promise((resolve) => { resolveFn = resolve; });
  const finish = (value) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolveFn(value);
  };
  const timer = setTimeout(() => finish({ timeout: true }), timeoutMs);
  return {
    requestId: id,
    promise,
    handle(msgOrEvent) {
      const r = parsePickFileResult(msgOrEvent, id);
      if (r) finish(r);
    },
    cancel() {
      finish({ cancelled: true });
    },
  };
}

/** 服务端危险清单 `{ keyword, text }` → `DangerSqlConfirm` 的 `{ reason, sql }`。 */
function toDangerStatements(list) {
  if (!Array.isArray(list)) return [];
  return list.map((d) => ({
    reason: String(d?.keyword ?? ""),
    sql: String(d?.text ?? ""),
  }));
}

module.exports = {
  buildPickFileRequest,
  parsePickFileResult,
  createPickFileWaiter,
  newRequestId,
  toDangerStatements,
  PICK_TIMEOUT_MS,
  TIMEOUT_MESSAGE,
};
