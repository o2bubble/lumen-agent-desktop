// 给 TS 侧的类型声明（实现见 data-dir.cjs，测试见 data-dir.test.mjs）

export interface ResolveDataDirInput {
  pluginRoot: string;
  platform: NodeJS.Platform | string;
  env: Record<string, string | undefined>;
}

export function appDataRoot(platform: string, env: Record<string, string | undefined>): string | null;

/**
 * 数据目录选址：`DBX_DATA_DIR` 覆盖 → 安装布局用 `plugins-data/<name>` → 否则插件目录下 `.data`。
 */
export function resolveDataDir(input: ResolveDataDirInput): string;

export interface MigrateResult {
  migrated: boolean;
  reason?: string;
}

/** 老位置 → 新位置的一次性迁移；目标已存在则不动。 */
export function migrateLegacyData(
  legacyDir: string | null | undefined,
  targetDir: string | null | undefined,
  fs: typeof import("node:fs"),
  path?: typeof import("node:path"),
): MigrateResult;
