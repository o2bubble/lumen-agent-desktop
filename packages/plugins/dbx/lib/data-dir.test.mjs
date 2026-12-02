// ── 数据目录选址与迁移 ─────────────────────────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test lib/data-dir.test.mjs
//
// 背景：插件更新 = 删掉 `plugins/<name>` 再解新包 → 数据放插件目录里会被每次
// 更新清空（用户实测「每更新一次就要重填连接」）。新位置是宿主的
// `plugins-data/<name>`：更新不动、卸载才清。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { resolveDataDir, migrateLegacyData, appDataRoot } = require("./data-dir.cjs");

const WIN_APPDATA = "C:\\Users\\u\\AppData\\Roaming";

test("appDataRoot：三平台各自的根", () => {
  assert.equal(appDataRoot("win32", { APPDATA: WIN_APPDATA }), path.resolve(WIN_APPDATA));
  assert.equal(appDataRoot("win32", {}), null);
  assert.equal(
    appDataRoot("darwin", { HOME: "/Users/u" }),
    path.join("/Users/u", "Library", "Application Support"),
  );
  assert.equal(appDataRoot("linux", { HOME: "/home/u" }), path.join("/home/u", ".local", "share"));
  assert.equal(appDataRoot("linux", { XDG_DATA_HOME: "/x", HOME: "/home/u" }), path.resolve("/x"));
});

test("安装布局：<appdata>/<app>/plugins/dbx → <appdata>/<app>/plugins-data/dbx", () => {
  const pluginRoot = path.join(WIN_APPDATA, "com.claudecode.gui", "plugins", "dbx");
  const got = resolveDataDir({ pluginRoot, platform: "win32", env: { APPDATA: WIN_APPDATA } });
  assert.equal(got, path.join(WIN_APPDATA, "com.claudecode.gui", "plugins-data", "dbx"));
});

test("开发仓库：<repo>/packages/plugins/dbx → 仍用插件目录下的 .data（不污染 checkout）", () => {
  const pluginRoot = "C:\\Storage\\lumen-agent-desktop\\packages\\plugins\\dbx";
  const got = resolveDataDir({ pluginRoot, platform: "win32", env: { APPDATA: WIN_APPDATA } });
  assert.equal(got, path.join(pluginRoot, ".data"));
});

test("DBX_DATA_DIR 覆盖优先，且不做任何路径推断", () => {
  const got = resolveDataDir({
    pluginRoot: path.join(WIN_APPDATA, "com.claudecode.gui", "plugins", "dbx"),
    platform: "win32",
    env: { APPDATA: WIN_APPDATA, DBX_DATA_DIR: "D:\\tmp\\dbx" },
  });
  assert.equal(got, path.resolve("D:\\tmp\\dbx"));
});

test("取不到应用数据根 → 回落插件目录 .data（不猜路径）", () => {
  // 用 path.resolve 后的形状比较：Windows 上 "/opt/x" 会被解析成 C:\opt\x
  const pluginRoot = path.join(os.tmpdir(), "dbx-noappdata", "plugins", "dbx");
  const got = resolveDataDir({ pluginRoot, platform: "linux", env: {} });
  assert.equal(got, path.join(path.resolve(pluginRoot), ".data"));
});

// ── 迁移 ──────────────────────────────────────────────────────────

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dbx-datadir-${tag}-`));
}

test("迁移：旧目录存在、新目录不存在 → 整份复制（含 secret.key）", () => {
  const base = tmpDir("mig");
  const legacy = path.join(base, "plugins", "dbx", ".data");
  const target = path.join(base, "app", "plugins-data", "dbx");
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, "dbx.db"), "DB");
  fs.writeFileSync(path.join(legacy, "secret.key"), "K");

  const r = migrateLegacyData(legacy, target, fs);
  assert.equal(r.migrated, true);
  assert.equal(fs.readFileSync(path.join(target, "dbx.db"), "utf8"), "DB");
  assert.equal(fs.readFileSync(path.join(target, "secret.key"), "utf8"), "K");
  // 旧目录**保留**（在插件目录里，更新时自然会没）
  assert.equal(fs.existsSync(legacy), true);
});

test("迁移：目标已存在 → 不动它（绝不覆盖用户现有数据）", () => {
  const base = tmpDir("exist");
  const legacy = path.join(base, "old");
  const target = path.join(base, "new");
  fs.mkdirSync(legacy);
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(legacy, "x"), "OLD");
  fs.writeFileSync(path.join(target, "x"), "NEW");

  const r = migrateLegacyData(legacy, target, fs);
  assert.equal(r.migrated, false);
  assert.equal(r.reason, "target-exists");
  assert.equal(fs.readFileSync(path.join(target, "x"), "utf8"), "NEW");
});

test("迁移：旧目录不存在 → 什么都不做（新用户）", () => {
  const base = tmpDir("none");
  const r = migrateLegacyData(path.join(base, "old"), path.join(base, "new"), fs);
  assert.equal(r.migrated, false);
  assert.equal(r.reason, "no-legacy");
});

test("迁移：新旧同一目录 → 直接跳过", () => {
  const base = tmpDir("same");
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, "x"), "1");
  const r = migrateLegacyData(base, base, fs);
  assert.equal(r.migrated, false);
  assert.equal(r.reason, "same-dir");
});

test("迁移：中途失败不会留下「半个目标」—— 临时目录被清、目标仍未出现", () => {
  const base = tmpDir("fail");
  const legacy = path.join(base, "old");
  const target = path.join(base, "new");
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, "x"), "1");

  const brokenFs = {
    existsSync: fs.existsSync,
    mkdirSync: fs.mkdirSync,
    rmSync: fs.rmSync,
    renameSync: () => { throw new Error("boom"); },
    // 拷一半就炸
    cpSync: (src, dst) => { fs.mkdirSync(dst, { recursive: true }); fs.writeFileSync(path.join(dst, "half"), "h"); throw new Error("disk full"); },
  };
  const r = migrateLegacyData(legacy, target, brokenFs);
  assert.equal(r.migrated, false);
  assert.match(String(r.reason), /error/);
  assert.equal(fs.existsSync(target), false, "目标不能以半份状态出现");
});
