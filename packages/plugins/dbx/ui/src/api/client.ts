import { panelParams } from "../theme";

/**
 * 面板后端地址。
 *
 * 端口由宿主在 iframe URL 上注入（`?port=xxxxx`），是插件进程实际监听的端口。
 * 没有端口说明宿主没把进程拉起来 —— 这种情况要给出明确错误，而不是让每个
 * 请求都超时后再报「Failed to fetch」。
 */
const PORT = panelParams().port;

export const API_BASE = PORT ? `http://127.0.0.1:${PORT}` : "";

export class ApiError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * 后端有三种成功形状，客户端在这**一处**收敛掉：
 *
 *   { ok: true, result: X }        查询/翻页这类有结构化载荷的
 *   { ok: true, text: "..." }      AI 工具路径留下的字符串载荷
 *   { ok: true, ...payload }       状态/连接列表这类直接把字段放在顶层
 *
 * 三种都要认 —— 只认其中一种，另一种就会静默拿到 undefined
 * （`/api/status` 就是这样：字段在顶层，却按 `result` 取，状态永远「启动中」）。
 */
type ApiEnvelope = { ok?: boolean; error?: string; result?: unknown; text?: unknown } & Record<string, unknown>;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (!API_BASE) {
    throw new ApiError("面板没有拿到后台服务端口（URL 缺少 port 参数）—— 插件进程可能没启动");
  }
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, init);
  } catch (e) {
    throw new ApiError(`连不上插件后台服务：${(e as Error).message}`);
  }
  if (!res.ok) {
    throw new ApiError(`请求失败（HTTP ${res.status}）`);
  }
  const body = (await res.json()) as ApiEnvelope | null;
  if (!body || body.ok !== true) {
    throw new ApiError(body?.error ?? "未知错误");
  }
  if ("result" in body) return body.result as T;
  if ("text" in body) return body.text as T;
  return body as unknown as T;
}

export function get<T>(path: string): Promise<T> {
  return request<T>(path);
}

export function post<T>(path: string, payload: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? {}),
  });
}

export function del<T>(path: string): Promise<T> {
  return request<T>(path, { method: "DELETE" });
}

/** 全量替换类端点（如 `PUT /api/ai-safety`）。 */
export function put<T>(path: string, payload: unknown): Promise<T> {
  return request<T>(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? {}),
  });
}
