// ── 面板 store 的「取数 → 状态」小资源（纯逻辑，零依赖）─────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/async-state.test.mjs
//
// 8 个 zustand store 各自重写了一遍同样的东西：
//
//   const token = guard.next();
//   set({ status: "loading", error: null });
//   try { const data = await fetch(); if (!guard.isCurrent(token)) return;
//         set({ status: "done", data }); }
//   catch (e) { if (!guard.isCurrent(token)) return;
//               set({ status: "error", error: msg(e), data: null }); }
//
// 重复的代价不是行数，是**漏写**：historyStore 与 aiSafetyStore 的设置页
// 就没有守卫（旧响应会覆盖新响应），而「忘了写」不会报错，只会静默出错。
//
// 这里只统一「取数 → 状态」这一层。各 store 自己的数据形状、参数短路、
// 持久化、展开缓存都留在原处 —— 那才是它们彼此不同的部分。
//
// 注意：`load` 的返回值是 `{ ok, value }`，**不要**用 `value === undefined`
// 判失败（fetcher 合法返回 undefined 时无法区分）。ok=false 表示「失败或
// 已被更新的请求取代」，此时调用方不该再跑副作用。

"use strict";

/** 统一的错误文案：Error#message 优先，其余 String()。 */
function messageOf(e) {
  return (e && e.message) || String(e);
}

/**
 * 请求序号守卫：每次发起前 `next()` 拿 token，响应到达时 `isCurrent(token)`
 * 决定要不要采用。只在「同一资源可能并发/乱序」时需要 —— 每个独立资源
 * （如连接切换 vs 库切换）各用各的，互不干扰。
 */
function createRequestGuard() {
  let seq = 0;
  return {
    next() {
      return ++seq;
    },
    isCurrent(token) {
      return token === seq;
    },
  };
}

/**
 * 造一个受守卫的异步资源。
 *
 * options：
 *   status      状态字段名（默认 "status"）
 *   error       错误字段名（默认 "error"）
 *   value       成功数据写入的字段名；null = 不自动写（默认 null）
 *   busyStatus  进行中状态字段的值（默认 "loading"；syncStore 的执行用 "running"）
 *   doneStatus  成功时状态字段的值（默认 "done"；historyStore 用 "idle"）
 *   guard       外部传入的守卫（syncStore 的预览/执行共用一个时用）；
 *               缺省新建一个
 *
 * load(set, fetcher, hooks)：
 *   · 进 busy 时写 `{ [status]: busyStatus, [error]: null, ...hooks.start }`
 *   · 失败写 `{ [status]: "error", [error]: messageOf(e), [value]: null, ...hooks.fail }`
 *   · 成功写 `{ [status]: doneStatus, [error]: null, [value]: v, ...hooks.done(v) }`
 *   · **所有写入前都检查守卫** —— 被取代的响应一个字段都不写
 *
 * hooks 是普通对象（不是函数），只有 done 需要看返回值时用 `done(v)`。
 */
function createAsyncResource({
  status = "status",
  error = "error",
  value = null,
  busyStatus = "loading",
  doneStatus = "done",
  guard = createRequestGuard(),
} = {}) {
  const valueKey = value || null;

  function doneFields(v, hooks) {
    return {
      [status]: doneStatus,
      [error]: null,
      ...(valueKey ? { [valueKey]: v } : {}),
      ...(typeof hooks.done === "function" ? hooks.done(v) : hooks.done || {}),
    };
  }

  return {
    guard,

    /** 让在途请求作废（reset / clear / 参数变空时用）。 */
    cancel() {
      guard.next();
    },

    async load(set, fetcher, hooks = {}) {
      const token = guard.next();
      set({ [status]: busyStatus, [error]: null, ...(hooks.start || {}) });

      let v;
      try {
        v = await fetcher();
      } catch (e) {
        if (!guard.isCurrent(token)) return { ok: false };
        set({
          [status]: "error",
          [error]: messageOf(e),
          ...(valueKey ? { [valueKey]: null } : {}),
          ...(hooks.fail || {}),
        });
        return { ok: false };
      }

      if (!guard.isCurrent(token)) return { ok: false };
      set(doneFields(v, hooks));
      return { ok: true, value: v };
    },
  };
}

module.exports = {
  messageOf,
  createRequestGuard,
  createAsyncResource,
};
