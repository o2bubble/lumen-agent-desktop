// 给 TS 侧的类型声明（实现见 tunnel-config.cjs，测试见 tunnel-config.test.mjs）

/** 引擎连接配置里的 ssh 传输层（只支持密钥文件认证）。 */
export interface SshTransportLayer {
  type: "ssh";
  id: string;
  name: string;
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  password: string;
  key_path: string;
  key_passphrase: string;
  connect_timeout_secs: number;
  expose_lan: boolean;
  use_ssh_agent: boolean;
}

export interface TunnelInput {
  host: string;
  port: number;
  user: string;
  keyPath: string;
}

export interface BuildOpts {
  /** 返回 n 字节的 hex 串；默认 crypto.randomBytes。 */
  randomHex?: (n: number) => string;
}

/** 造一条引擎认的 ssh 层；id = `ssh-<12hex>`。 */
export function buildTransportLayer(input: TunnelInput, opts?: BuildOpts): SshTransportLayer;

export interface ValidateInput extends TunnelInput {
  /** keyPath 是否存在的现状（由调用方查 fs 后注入）。 */
  exists?: boolean;
  /** keyPath 是否是文件（同上）。 */
  isFile?: boolean;
}

/** 校验：合法返回 null，否则返回错误串。 */
export function validateTunnelInput(input: ValidateInput): string | null;

/**
 * 合并 `transport_layers`：layer 非空 → `[layer]`；null → `[]`（原文没有该键时不新增）。
 * 其余键原样保留。config_json 不是合法对象时抛错。
 */
export function applyTunnelToConfig(configJson: string, layer: SshTransportLayer | null): string;
