// ── AI 审批弹窗的展示逻辑（纯函数，零依赖）──────────────────────────
//
// spec `.scratch/dbx-ai-safety/spec.md`「面板 UI」节。组件只负责渲染，
// 「还剩多久 / 怎么分组 / 按钮叫什么」这类会被用户当成事实的判断集中在这里。
//
// 运行测试: node --test src/lib/approval-view.test.mjs

"use strict";

const MONTH = 60000;

/** 时间字段可能是 ISO 串，也可能是毫秒数（服务端序列化方式待定，两种都认）。 */
function toMs(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v) {
    const n = Date.parse(v);
    if (!Number.isNaN(n)) return n;
  }
  return null;
}

/**
 * 剩余毫秒。
 *
 * 以 `expiresAt` 为准（服务端的 `remainingMs` 只是那次响应的快照，轮询间隔里
 * 已经过时）。已过期**钳到 0**：负数倒计时会让用户以为还有时间，
 * 而服务端此刻早已按超时拒绝处理。
 */
function remainingMs(item, now) {
  const expires = toMs(item && item.expiresAt);
  if (expires !== null) return Math.max(0, expires - (typeof now === "number" ? now : Date.now()));
  const snap = typeof (item && item.remainingMs) === "number" ? item.remainingMs : 0;
  return Math.max(0, snap);
}

/** 倒计时文案：不足 1 分钟只给秒；超过 1 分钟给「N 分 M 秒」。 */
function formatRemaining(ms) {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  if (total < 60) return `${total} 秒`;
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, "0");
  return `${m} 分 ${s} 秒`;
}

const expiryOf = (item) => {
  const n = toMs(item && item.expiresAt);
  return n === null ? Infinity : n;
};

/**
 * 按连接分组；组内、组间都按到期时间升序（先快到期的在前）——
 * 用户的注意力应该先落在最快要失效的那张卡上。
 *
 * 纯函数：返回新对象/新数组，不改动入参（测试钉住）。
 */
function groupPending(items) {
  const list = Array.isArray(items) ? items : [];
  const groups = new Map();
  for (const it of list) {
    if (!it) continue;
    const key = String(it.connectionId ?? "");
    let g = groups.get(key);
    if (!g) {
      g = { connectionId: it.connectionId, connectionName: it.connectionName || key, items: [] };
      groups.set(key, g);
    }
    g.items.push(it);
  }
  const out = [...groups.values()];
  for (const g of out) g.items.sort((a, b) => expiryOf(a) - expiryOf(b));
  out.sort((a, b) => expiryOf(a.items[0]) - expiryOf(b.items[0]));
  return out;
}

const ACTION_LABELS = {
  allow_once: "允许一次",
  allow_always: "总是允许",
  deny: "拒绝",
};

/** 动作 → 按钮文案。认不出的动作原样回显，不让它静默消失。 */
function actionLabel(action) {
  return ACTION_LABELS[action] ?? String(action);
}

module.exports = {
  remainingMs,
  formatRemaining,
  groupPending,
  actionLabel,
};
