// ── 面板 HTTP 路由表（纯逻辑，零依赖）────────────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test lib/http-router.test.mjs
//
// ## 为什么要有它
//
// `server.cjs` 原先是 37 条 `if (url.pathname === "/api/…" && req.method === …)`
// 的链子，每条各自 try/catch、各自手写 `{ ok:false, error:String(e?.message||e) }`。
// 结果是：一个端点可能返回什么形状，只能靠读那 20 行才知道；客户端也不得不嗅探
// （`result` / `text` / 原样 ?）—— 那个嗅探已经造成三次真 bug。
//
// 这张表把这件事实收成一处：**路由决定「谁来处理」**，dispatch（在 server.cjs）
// 决定「信封长什么样」。handler 只返回载荷。
//
// ## 约定
//
//   route("POST", "/api/objects", async (ctx) => ({ groups }))
//   route("POST", "/api/ai-approvals/:id", handler)     // :id 进 ctx.params
//   route("GET",  "/api/export", handler, { raw: true }) // 自己写响应，不套信封
//
// 只有 `/api/export` 用 raw：它返回文件，没有 JSON 信封可言。

"use strict";

/** 非 200 响应的显式表达。业务失败（HTTP 200 + ok:false）不要用它。 */
class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

const DEFAULT_BODY_LIMIT = 8 * 1024 * 1024;

/**
 * 把 `/api/ai-approvals/:id` 编成正则。段名必须是 `[A-Za-z_][A-Za-z0-9_]*`，
 * 其余字符按字面量转义 —— 路径里出现 `.` 之类不该当通配。
 */
function compilePath(path) {
  const keys = [];
  const parts = String(path).split("/");
  const pattern = parts
    .map((seg) => {
      if (seg.startsWith(":")) {
        const name = seg.slice(1);
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
          throw new Error(`路由参数名非法：${JSON.stringify(name)}（路径 ${path}）`);
        }
        keys.push(name);
        return "([^/]+)";
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return { regex: new RegExp(`^${pattern}/?$`), keys };
}

function createRouter() {
  const routes = [];

  /**
   * 注册一个路由。重复注册（同 method + 同 path）直接抛 —— 静默覆盖会让
   * 「加了个新端点却没生效」变成只有真机才发现的 bug。
   */
  function route(method, path, handler, opts = {}) {
    const m = String(method).toUpperCase();
    if (typeof handler !== "function") throw new Error(`路由 ${m} ${path} 的 handler 不是函数`);
    if (routes.some((r) => r.method === m && r.path === path)) {
      throw new Error(`路由重复注册：${m} ${path}`);
    }
    const { regex, keys } = compilePath(path);
    routes.push({
      method: m,
      path,
      regex,
      keys,
      handler,
      raw: opts.raw === true,
      bodyLimit: Number.isFinite(opts.bodyLimit) && opts.bodyLimit > 0 ? opts.bodyLimit : DEFAULT_BODY_LIMIT,
    });
    return routes[routes.length - 1];
  }

  /**
   * 匹配。返回 `{ handler, params, route, pathMatched }`：
   *   · 命中 → params 已解码
   *   · 路径对但方法不对 → `pathMatched: true, handler: null`（dispatch 回 405 语义）
   *   · 都没中 → null
   */
  function match(method, pathname) {
    const m = String(method || "").toUpperCase();
    let pathMatched = false;
    for (const r of routes) {
      const hit = r.regex.exec(pathname);
      if (!hit) continue;
      pathMatched = true;
      if (r.method !== m) continue;
      const params = {};
      r.keys.forEach((k, i) => {
        try { params[k] = decodeURIComponent(hit[i + 1]); } catch { params[k] = hit[i + 1]; }
      });
      return { handler: r.handler, params, route: r, pathMatched: true };
    }
    return pathMatched ? { handler: null, params: {}, route: null, pathMatched: true } : null;
  }

  /** 供测试/形状断言遍历：返回注册快照（不含 handler 的闭包）。 */
  function list() {
    return routes.map((r) => ({ method: r.method, path: r.path, raw: r.raw, bodyLimit: r.bodyLimit }));
  }

  return { route, match, list, routes };
}

/** 成功信封。`result` 是唯一载荷位 —— 不要往里塞别的键。 */
function ok(result) {
  return { ok: true, result };
}

/** 业务失败信封（HTTP 仍 200）。`code` 给机器读，`error` 给人读。 */
function fail(error, code) {
  const e = String(error == null ? "" : error instanceof Error ? error.message : error);
  return code ? { ok: false, error: e, code } : { ok: false, error: e };
}

module.exports = { createRouter, compilePath, HttpError, ok, fail, DEFAULT_BODY_LIMIT };
