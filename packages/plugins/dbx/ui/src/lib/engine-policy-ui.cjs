// ── 「AI 引擎权限」区的纯逻辑（ticket 03）────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test --test-concurrency=1 src/lib/engine-policy-ui.test.mjs
//
// 文案与请求形状放在这里而不是组件里，理由：它们是**给用户看的话**和
// **发给后端的契约**，改了要能一眼测到。组件只负责摆版式。
//
// 档位与 lib/engine-policy.cjs（插件后端）同口径；这里不 require 后端文件
// （面板与插件根分属两个打包根），用测试钉住两处一致。

"use strict";

const LEVELS = ["none", "read", "write", "full"];

/** 四档的单选文案。说明必须各不相同 —— 否则用户分不清该选哪个。 */
const LEVEL_OPTIONS = [
  {
    value: "none",
    label: "none 全部拒绝",
    description: "引擎拒绝 AI 的一切操作，面板本身也不能通过引擎写库。除非你在排查，不建议选。",
  },
  {
    value: "read",
    label: "read 只读",
    description: "只允许查询、看结构。即使插件层出了错，引擎也不会替 AI 执行任何写操作。",
  },
  {
    value: "write",
    label: "write 读写",
    description: "允许建表、改数据等普通写操作；DROP 这类危险语句仍由插件「AI 审批」逐条确认。",
  },
  {
    value: "full",
    label: "full 不限制",
    description: "引擎不再拦任何操作（插件首次启动的默认档，面板的写操作也依赖它）。",
  },
];

/** 两层关系：引擎档位是上限，插件审批是逐条确认。 */
const RELATION_HINT =
  "两层策略同时生效：引擎档位是「上限」—— AI 碰不到上限之外的操作；" +
  "插件「AI 审批」是「逐条确认」—— 同一档位内的写/危险操作还要你点同意。" +
  "两者是「与」的关系：任一拒绝，操作就不执行。";

const RESTART_HINT = "引擎已重启 —— 正在跑的查询会被打断，请重新执行。";

function validateLevel(level) {
  return typeof level === "string" && LEVELS.includes(level);
}

/** PUT 请求体：后端只认这一个字段。 */
function toPutPayload(level) {
  if (!validateLevel(level)) {
    throw new TypeError(`defaultAccess 只能是 ${LEVELS.join(" / ")}，收到 ${JSON.stringify(level)}`);
  }
  return { defaultAccess: level };
}

/**
 * 把 GET /api/engine-policy 的响应收成一个形状。
 *
 * 认两种信封：`{ result: {...} }`（后端原样）与扁平 `{...}`（api/client 已剥壳）。
 * 档位非法 → full（与后端 readDefaultAccess 同口径）；没有 pluginPolicy → null，
 * 不编默认值（界面据此决定要不要显示「插件策略」那一列）。
 */
function normalizeFromGet(raw) {
  const body = raw && typeof raw === "object" ? raw : {};
  const payload = body.result && typeof body.result === "object" ? body.result : body;
  const level = validateLevel(payload.defaultAccess) ? payload.defaultAccess : "full";
  const p = payload.pluginPolicy;
  const pluginPolicy =
    p && typeof p === "object" ? { read: p.read, write: p.write, danger: p.danger } : null;
  return { defaultAccess: level, pluginPolicy };
}

module.exports = {
  LEVELS,
  LEVEL_OPTIONS,
  RELATION_HINT,
  RESTART_HINT,
  validateLevel,
  toPutPayload,
  normalizeFromGet,
};
