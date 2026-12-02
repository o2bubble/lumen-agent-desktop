// ── 引擎访问策略的纯逻辑（ticket 03）──────────────────────────────
//
// 引擎（dbx-mcp）在**启动时**读 `<dataDir>/dbx.db` 的
// `app_settings.settings_json.mcp_access_policy`，决定 AI 能做什么：
//   none  引擎拒绝一切
//   read  只允许读
//   write 允许读与写（DDL/DML）
//   full  不加限制
//
// server.cjs 的 ensureWritePolicy() 在策略缺失时写 `DEFAULT_ACCESS_POLICY`
// （full —— 面板的写操作也要靠它），用户通过本票的界面改档位后就不该再被改回去。
//
// 这里只收/返回 JSON 字符串，不碰 fs：读写库由 server.cjs 做，测试直接用字符串。

"use strict";

/** 四个档位，从紧到松。 */
const LEVELS = ["none", "read", "write", "full"];

/**
 * 引擎策略的默认对象 —— **唯一一份**。
 *
 * ensureWritePolicy（首次启动写全量）与 withDefaultAccess（补 mcp_access_policy
 * 时用）必须用同一个形状；各自抄一份的话，改了 version 或规则默认值就会出现
 * 「首启写的」和「UI 补全的」两个版本，而它们都叫「默认」。
 *
 * 每次返回新对象：调用方会往里塞它自己的 shape，共享引用会被悄悄改掉。
 */
function defaultAccessPolicy() {
  return {
    version: 2,
    defaultAccess: "full",
    visibility: "all",
    rules: [],
    pluginToolsMode: "auto",
  };
}

/** 四档之一？ */
function validateLevel(level) {
  return typeof level === "string" && LEVELS.includes(level);
}

/** 宽松解析 settings_json：坏 JSON / 非对象 → null。 */
function parseSettings(settingsJson) {
  if (typeof settingsJson !== "string" || !settingsJson.trim()) return null;
  try {
    const v = JSON.parse(settingsJson);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * 从 settings_json 读引擎当前档位。
 *
 * 坏 JSON / 缺 `mcp_access_policy` / 缺 `defaultAccess` → `"full"`：
 * 与 ensureWritePolicy 的默认一致；也是引擎自己的默认放宽档
 * （引擎在策略缺失时会按自己的内置默认跑，我们不假装它比那更严）。
 * `defaultAccess` 不是合法档位（库里被外部写坏）同样回落 full。
 */
function readDefaultAccess(settingsJson) {
  const settings = parseSettings(settingsJson);
  const policy = settings && settings.mcp_access_policy;
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) return "full";
  return validateLevel(policy.defaultAccess) ? policy.defaultAccess : "full";
}

/**
 * 返回新的 settings_json：**只改** `mcp_access_policy.defaultAccess`。
 *
 * · 其它键（settings_json 的顶层键、policy 的 visibility/rules/pluginToolsMode）
 *   原样保留 —— 它们归引擎维护，插件不认识就不能丢。
 * · 原本没有 `mcp_access_policy` → 用 defaultAccessPolicy() 补全（与
 *   ensureWritePolicy 同一份），再把档位放进去。
 * · 坏 JSON → 当成空对象处理（不要吞掉用户档位：能解析出来就已经是上面的分支）。
 *
 * `level` 必须是四档之一；非法就抛 TypeError —— 这是编程错误，不该静默写库。
 */
function withDefaultAccess(settingsJson, level) {
  if (!validateLevel(level)) {
    throw new TypeError(`defaultAccess 只能是 ${LEVELS.join(" / ")}，收到 ${JSON.stringify(level)}`);
  }
  const settings = parseSettings(settingsJson) || {};
  const existing = settings.mcp_access_policy;
  const policy =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? existing
      : defaultAccessPolicy();
  const next = { ...settings, mcp_access_policy: { ...policy, defaultAccess: level } };
  return JSON.stringify(next);
}

/**
 * 首启补策略的决策（纯函数）：settings_json 里**已有** `mcp_access_policy`
 * → 不动（尊重用户档位）；否则合并写入默认档位。
 *
 * ⚠️ 「合并」不是修饰词：engine 自己的 `app_settings.settings_json` 里还有
 * 别的顶层键（引擎维护）。早先 ensureWritePolicy 直接 INSERT 一个只含
 * `{mcp_access_policy}` 的新对象 —— 把引擎的其它设置静默丢了。
 */
function planInitialPolicy(settingsJson) {
  const settings = parseSettings(settingsJson);
  if (settings && settings.mcp_access_policy) {
    return {
      write: false,
      settingsJson: typeof settingsJson === "string" ? settingsJson : null,
    };
  }
  return {
    write: true,
    settingsJson: withDefaultAccess(settingsJson, defaultAccessPolicy().defaultAccess),
  };
}

module.exports = {
  LEVELS,
  defaultAccessPolicy,
  validateLevel,
  parseSettings,
  readDefaultAccess,
  withDefaultAccess,
  planInitialPolicy,
};
