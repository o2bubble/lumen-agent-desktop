// 给 TS 侧的类型声明（实现见 engine-policy.cjs，测试见 engine-policy.test.mjs）
// ticket 03：引擎 AI 访问策略（app_settings.settings_json.mcp_access_policy）的纯逻辑。

export type EngineLevel = "none" | "read" | "write" | "full";

export const LEVELS: readonly EngineLevel[];

/** 引擎策略默认对象（与 server.cjs ensureWritePolicy 共用同一份）。每次返回新对象。 */
export interface EngineAccessPolicy {
  version: 2;
  defaultAccess: EngineLevel;
  visibility: string;
  rules: unknown[];
  pluginToolsMode: string;
}
export function defaultAccessPolicy(): EngineAccessPolicy;

export function validateLevel(level: unknown): level is EngineLevel;

/** 宽松解析；坏 JSON / 非对象 → null。 */
export function parseSettings(settingsJson: string | null | undefined): Record<string, unknown> | null;

/** 坏 JSON / 缺字段 → "full"。 */
export function readDefaultAccess(settingsJson: string | null | undefined): EngineLevel;

/** 只改 mcp_access_policy.defaultAccess；其余原样。非法档位抛 TypeError。 */
export function withDefaultAccess(settingsJson: string | null | undefined, level: EngineLevel): string;
