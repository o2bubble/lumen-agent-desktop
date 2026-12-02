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
 * 面板端点**只有一种**响应形状（见 server.cjs 的 `registerPanelRoutes`）：
 *
 *   { ok: true,  result: X }            成功
 *   { ok: false, error: "…", code?: "…" } 业务失败（HTTP 仍 200）
 *
 * 早先这里还认「顶层 text」与「原样返回」两种 —— 那个嗅探已经造成三次真 bug
 * （DDL 弹窗收到字符串、结构同步执行找不到 result、单元格编辑返回值）。
 * 现在只认一种；不是这个形状就报错。
 */
type ApiEnvelope = { ok?: boolean; error?: string; code?: string; result?: unknown } & Record<string, unknown>;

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
    throw new ApiError(body?.error ?? "未知错误", body?.code);
  }
  // 只有一种成功形状。留「原样返回」兜底等于给第六种形状开门，所以直接报错，
  // 并带上实际收到的键名 —— 排查时一眼能看出是哪个端点没走路由表。
  if (!("result" in body)) {
    throw new ApiError(
      `端点返回了非预期形状（缺 result）：${Object.keys(body).join(", ") || "空对象"}`,
    );
  }
  return body.result as T;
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
