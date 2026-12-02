// ── 插件数据目录的选址与迁移（纯逻辑 + 一个可注入的拷贝动作）──────────
//
// 运行: cd packages/plugins/dbx && node --test lib/data-dir.test.mjs
//
// ## 为什么数据不能放在插件目录里
//
// 宿主「更新插件」= `remove_dir_all(plugins/<name>)` 再解新包
// （apps/gui/src-tauri/src/lib.rs 的 install_plugin_package）。数据放在
// `<插件>/.data` 会**每次更新都被清空** —— 用户每升一次版本就要重填连接配置。
//
// 宿主的约定是：
//   · `plugins-data/<name>/` —— 更新**不动**它，卸载才清（cleanup_plugin_residue）
//   · 旧版插件没有用它，因为宿主只把 `CLAUDE_PLUGIN_DATA_DIR` 传给**卸载 hook**，
//     普通插件进程拿不到 —— 所以这里按同样的路径规则自己算。
//
// ## 为什么还要迁移
//
// 老用户的连接在 `<插件>/.data` 里（含 secret.key —— 不搬的话密码也解不开）。
// 新位置为空且旧位置存在时，复制过去；**绝不覆盖**已有数据。

"use strict";

const path = require("node:path");

/** 各平台的「应用数据根」。取不到返回 null（调用方按未安装处理）。 */
function appDataRoot(platform, env) {
  const e = env || {};
  if (platform === "win32") return e.APPDATA ? path.resolve(e.APPDATA) : null;
  if (platform === "darwin") {
    return e.HOME ? path.join(e.HOME, "Library", "Application Support") : null;
  }
  if (e.XDG_DATA_HOME) return path.resolve(e.XDG_DATA_HOME);
  return e.HOME ? path.join(e.HOME, ".local", "share") : null;
}

/**
 * 选数据目录。
 *
 * | 条件 | 结果 |
 * |---|---|
 * | `env.DBX_DATA_DIR` 非空 | 用它（测试/调试的覆盖口，不做迁移） |
 * | 插件目录在系统应用数据根下的 `…/plugins/<name>` | `<根>/<app>/plugins-data/<name>` |
 * | 其它（开发仓库里跑） | `<插件>/.data`（与历史行为一致，不污染 checkout） |
 */
function resolveDataDir({ pluginRoot, platform, env } = {}) {
  const e = env || {};
  const override = typeof e.DBX_DATA_DIR === "string" ? e.DBX_DATA_DIR.trim() : "";
  if (override) return path.resolve(override);

  const root = appDataRoot(platform, e);
  const pluginsDir = path.dirname(path.resolve(pluginRoot));
  // 安装了的情形：插件在应用数据根之下（win: %APPDATA%\com.xxx\plugins\dbx）
  const installed = !!root && path.resolve(pluginsDir).startsWith(root + path.sep);
  if (installed) {
    return path.join(path.dirname(pluginsDir), "plugins-data", path.basename(path.resolve(pluginRoot)));
  }
  return path.join(path.resolve(pluginRoot), ".data");
}

/**
 * 把老位置的数据搬进新位置。`fs` 可注入（测试用内存实现也不必真拷盘）。
 *
 * 三条硬约束：
 *   ① 目标已存在 → 什么都不做（永不覆盖用户现有数据）
 *   ② 先复制到 `<目标>.migrating` 再 rename —— 拷一半崩掉不会留下「看似可用」的半个库
 *   ③ 旧目录**不删**：它在插件目录里，下次更新会自然消失；现在删没有收益、只有风险
 *
 * @returns {{ migrated: boolean, reason?: string }}
 */
function migrateLegacyData(legacyDir, targetDir, fs, pathMod) {
  const f = fs;
  const p = pathMod || path;
  try {
    if (!legacyDir || !targetDir) return { migrated: false, reason: "missing-args" };
    if (p.resolve(legacyDir) === p.resolve(targetDir)) return { migrated: false, reason: "same-dir" };
    if (f.existsSync(targetDir)) return { migrated: false, reason: "target-exists" };
    if (!f.existsSync(legacyDir)) return { migrated: false, reason: "no-legacy" };

    const tmp = `${targetDir}.migrating`;
    try { f.rmSync(tmp, { recursive: true, force: true }); } catch { /* 上次残留 */ }
    f.mkdirSync(p.dirname(targetDir), { recursive: true });
    f.cpSync(legacyDir, tmp, { recursive: true });
    // 目标在这期间被人建出来了（并发启动）→ 以它为准，丢弃本次拷贝
    if (f.existsSync(targetDir)) { f.rmSync(tmp, { recursive: true, force: true }); return { migrated: false, reason: "raced" }; }
    f.renameSync(tmp, targetDir);
    return { migrated: true };
  } catch (e) {
    return { migrated: false, reason: `error: ${String(e && e.message ? e.message : e)}` };
  }
}

module.exports = { resolveDataDir, migrateLegacyData, appDataRoot };
