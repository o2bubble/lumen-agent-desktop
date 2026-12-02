// 给 TS 侧的类型声明（实现见 tunnel-ui.cjs，测试见 tunnel-ui.test.mjs）

export interface TunnelForm {
  enabled: boolean;
  host: string;
  port: string | number;
  user: string;
  keyPath: string;
}

/** 逐字段错误；合法返回 {}。 */
export type TunnelFieldErrors = Partial<Record<"host" | "port" | "user" | "keyPath", string>>;

export interface TunnelSetPayload {
  connectionId: string;
  host: string;
  port: number;
  user: string;
  keyPath: string;
}

export interface PickFileRequestMessage {
  source: "plugin:viewer:dbx";
  kind: "pick-open-file";
  payload: { requestId: string; filters: unknown[] };
}

export const DEFAULT_SSH_PORT: number;

export function defaultPort(v: string | number | null | undefined): number | string;
export function isEnabledForm(form: { enabled?: boolean } | null | undefined): boolean;
export function validateTunnelForm(form: Partial<TunnelForm>): TunnelFieldErrors;
export function toSetPayload(connectionId: string, form: Partial<TunnelForm>): TunnelSetPayload;
export function buildPickFileRequest(opts?: { requestId?: string }): PickFileRequestMessage;
export function parsePickFileResult(msgOrEvent: unknown, requestId: string): { path: string | null } | null;
export function saveOutcome(opts: { tunnel: boolean; tunnelError?: string | null }): {
  ok: boolean;
  message: string;
};
