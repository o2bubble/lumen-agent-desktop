// 给 TS 侧的类型声明（实现见 http-router.cjs，测试见 http-router.test.mjs）

export interface RouteOptions {
  /** 自己写响应（文件下载），不套 JSON 信封。目前只有 /api/export。 */
  raw?: boolean;
  /** 请求体上限，缺省 8 MB。 */
  bodyLimit?: number;
}

export interface RouteMatch {
  handler: ((ctx: unknown) => Promise<unknown>) | null;
  params: Record<string, string>;
  route: { method: string; path: string; raw: boolean; bodyLimit: number } | null;
  /** 路径命中但方法不对时为 true（dispatch 据此区分 404 与 405）。 */
  pathMatched: boolean;
}

export interface Router {
  route(
    method: string,
    path: string,
    handler: (ctx: unknown) => Promise<unknown> | unknown,
    opts?: RouteOptions,
  ): unknown;
  match(method: string, pathname: string): RouteMatch | null;
  list(): Array<{ method: string; path: string; raw: boolean; bodyLimit: number }>;
}

export function createRouter(): Router;
export function compilePath(path: string): { regex: RegExp; keys: string[] };
export function ok(result: unknown): { ok: true; result: unknown };
export function fail(error: unknown, code?: string): { ok: false; error: string; code?: string };

export class HttpError extends Error {
  constructor(status: number, message: string, code?: string);
  status: number;
  code?: string;
}

export const DEFAULT_BODY_LIMIT: number;
