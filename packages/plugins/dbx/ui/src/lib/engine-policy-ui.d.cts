// 给 TS 侧的类型声明（实现见 engine-policy-ui.cjs，测试见 engine-policy-ui.test.mjs）

export type EngineLevel = "none" | "read" | "write" | "full";
export type PluginTierPolicy = { read: string; write: string; danger: string };

export const LEVELS: readonly EngineLevel[];

export interface LevelOption {
  value: EngineLevel;
  label: string;
  description: string;
}
export const LEVEL_OPTIONS: readonly LevelOption[];

export const RELATION_HINT: string;
export const RESTART_HINT: string;

export function validateLevel(level: unknown): level is EngineLevel;
export function toPutPayload(level: EngineLevel): { defaultAccess: EngineLevel };

export interface EnginePolicyView {
  defaultAccess: EngineLevel;
  pluginPolicy: PluginTierPolicy | null;
}
export function normalizeFromGet(raw: unknown): EnginePolicyView;
