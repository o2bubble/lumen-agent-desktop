// ── SSH 隧道配置：形状构造 / 校验 / 合并（纯逻辑，零 IO）──
//
// spec `.scratch/dbx-stage4/spec.md`「隧道配置存在哪、怎么写」「端点」。
//
// 隧道是引擎连接配置 `connections.config_json` 里 `transport_layers` 数组的一项。
// 我们**只维护这一个键**：其余字段（含引擎将来加的）一律原样回写 —— 直接改引擎
// 自己维护的表，是本档最大的风险，缓解手段就是「只碰子集 + 写前备份 + 写后重启」。
//
// 只支持**密钥文件认证**：密码/口令在引擎里走加密列（`connection_secrets`），
// 外部程序没法安全地替它加密；往明文列塞密码违背插件的承诺，不做。
//
// 本模块不碰 fs、不读时间：`keyPath` 的存在性由调用方注入；id 的随机源可注入
// （默认 `crypto.randomBytes`）。

"use strict";

const crypto = require("node:crypto");

/** 造一条引擎认的 ssh 传输层。`randomHex(n)` 返回 n 字节的 hex。 */
function buildTransportLayer({ host, port, user, keyPath }, { randomHex } = {}) {
  const hex = randomHex || ((n) => crypto.randomBytes(n).toString("hex"));
  return {
    type: "ssh",
    id: `ssh-${hex(6)}`,
    name: "",
    enabled: true,
    host,
    port,
    user,
    password: "",
    key_path: keyPath,
    key_passphrase: "",
    connect_timeout_secs: 10,
    expose_lan: false,
    use_ssh_agent: false,
  };
}

/**
 * 校验面板传来的隧道输入。返回错误串，合法返回 null。
 *
 * `exists` / `isFile` 由调用方查完 fs 传进来（纯逻辑不碰 fs）—— 它们描述的是
 * `keyPath` 的真实现状，所以 keyPath 非空是查它们的前提。
 */
function validateTunnelInput({ host, port, user, keyPath, exists, isFile } = {}) {
  if (typeof host !== "string" || !host.trim()) return "host 不能为空";
  if (!Number.isInteger(port) || port < 1 || port > 65535) return "port 必须是 1..65535 的整数";
  if (typeof user !== "string" || !user.trim()) return "user 不能为空";
  if (typeof keyPath !== "string" || !keyPath.trim()) return "keyPath 不能为空";
  const p = keyPath.trim();
  // Windows 上 path.isAbsolute("C:/x") 与 "/x" 都认；接不接受由调用方注入 fs 判断
  const isAbs = /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(p);
  if (!isAbs) return "keyPath 必须是绝对路径";
  if (!exists) return `私钥文件不存在：${p}`;
  if (!isFile) return `keyPath 不是文件：${p}`;
  return null;
}

/**
 * 把 config_json 里的 `transport_layers` 换成 `[layer]`（或清空），返回新的 JSON 文本。
 *
 * **其余键必须原样保留**（含将来引擎加的未知字段）。做法：`JSON.parse` 后逐键
 * 复制到新对象 —— id / name / db_type / … 的值与顺序都与原文一致，`JSON.stringify`
 * 输出的前缀因此与原文逐字节相同。不能用「新建对象只写我们的字段」的写法，那会
 * 把 `save_password`、`future_v9` 之类引擎字段全部抹掉。
 *
 * `layer === null` 且原文没有 `transport_layers` → 不新增这个键（不凭空造）。
 */
function applyTunnelToConfig(configJson, layer) {
  let cfg;
  try {
    cfg = JSON.parse(configJson);
  } catch (e) {
    throw new Error(`config_json 不是合法 JSON：${e?.message || e}`);
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
    throw new Error("config_json 不是对象（引擎应当存的是连接配置对象）");
  }
  const out = {};
  for (const k of Object.keys(cfg)) {
    if (k === "transport_layers") continue;
    out[k] = cfg[k];
  }
  if (layer) out.transport_layers = [layer];
  else if ("transport_layers" in cfg) out.transport_layers = [];
  return JSON.stringify(out);
}

module.exports = { buildTransportLayer, validateTunnelInput, applyTunnelToConfig };
