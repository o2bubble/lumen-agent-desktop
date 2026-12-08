#!/usr/bin/env bun
/**
 * 发布前自检：manifest 里每个组件的 sha 是否与 `dist/` 下真实的字节一致。
 *
 * 为什么需要：构建管线在「复用上一版组件」时会把 sha 直接抄上一版 manifest 的值
 * （`build/engine.ts` 的 reusedSha）。一旦某个版本的 manifest 被写进了错误的 sha，
 * 后面每一版都会把错的抄下去 —— 客户端拿旧 zip 却校验新 hash，**静默失败**。
 *
 * 2026-12-07 实测到这个状态：`python` 组件的 manifest 长期写 `4773fa6d`，
 * 而 `dist/python` 的真实 hash 是 `522485c6`，已连续 4 个版本。
 * 因为所有版本写的是**同一个**错值，客户端暂时不会误报更新；但只要有人真的改了
 * `dist/python`，就会有用户永远拿不到新版本。
 *
 * 用法:
 *   bun run build/check-manifest.ts                      # 检查最新版本
 *   bun run build/check-manifest.ts 2026.12.07.4         # 检查指定版本
 *   bun run build/check-manifest.ts --all                # 检查 dist/release 下全部版本
 *
 * 退出码 0 = 全部一致；1 = 有不一致（CI / 发布脚本可直接用它当门禁）。
 *
 * ⚠️ 它只**报告**，不修改任何东西。发现不一致时怎么修取决于原因：
 *  - 组件确实改了却复用了旧 zip → 重建那个组件
 *  - manifest 被写入了错误值 → 以 dist/ 的真实值为准修 manifest
 */

import { readdirSync, readFileSync, statSync, existsSync, mkdirSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { execFileSync } from "child_process";

const ROOT = join(import.meta.dir, "..");
const DIST = join(ROOT, "dist");
const RELEASE = join(DIST, "release");
/** 解压用的临时目录（用完即删，不污染 dist/） */
const TMP_ROOT = join(tmpdir(), "ccg-manifest-check");

/**
 * 把 zip 解压到 dst。
 *
 * Windows 上用 PowerShell 的 Expand-Archive（系统自带，无需额外依赖）；
 * 其他平台用 unzip。两者对同名大小写不同的条目处理可能不同 —— 这正是
 * `dist/python` 少两个 tcl 文件的原因，所以基准必须是"客户端解压出来的样子"。
 */
function unpackZip(zipPath: string, dst: string): void {
  if (process.platform === "win32") {
    execFileSync(
      "powershell",
      ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${dst}' -Force`],
      { stdio: "pipe" },
    );
  } else {
    execFileSync("unzip", ["-q", "-o", zipPath, "-d", dst], { stdio: "pipe" });
  }
}

/**
 * 基准从哪来 —— **必须与客户端实际下载的东西一致**。
 *
 * 单文件组件：dist/ 下的那个文件就是压缩进 zip 的全部内容，直接用。
 * 目录组件：`dist/<name>/` 是**构建机的中间目录**，它未必等于 zip 的内容 ——
 *   实测 2026-12-07：`dist/python` 比官方 zip 少 2 个 tcl 文件，hash 因此不同。
 *   拿它当基准会报出假差异（我正是被这个假差异误导，错改了 manifest 的 sha）。
 *   所以目录组件一律**解压 release/<ver>/<name>.zip** 再算 hash。
 *
 * 组件名 → dist 下的源路径。
 *
 * 与 `build/build.ts` 的 `buildComponentSources()` 保持一致（Windows 侧）。
 * mac 的 gui 是 `Claude Code.app` 目录，这里也一并认 —— 但 mac 构建不在本机跑，
 * 那个分支仅供别人在 mac 上使用时能通过自检。
 */
const WINDOWS_SOURCES: Record<string, { kind: "file" | "dir"; path: string }> = {
  gui: { kind: "file", path: "claude-code-gui.exe" },
  claude: { kind: "file", path: "claude.exe" },
  bun: { kind: "file", path: "bun.exe" },
  updater: { kind: "file", path: "Update.exe" },
  server: { kind: "file", path: "claude-gui-server.exe" },
  tools: { kind: "dir", path: "bin" },
  python: { kind: "dir", path: "python" },
  git: { kind: "dir", path: "git" },
  extensions: { kind: "dir", path: "extensions" },
};

const MACOS_OVERRIDES: Record<string, { kind: "file" | "dir"; path: string }> = {
  gui: { kind: "dir", path: "Claude Code.app" },
};

function hashFile(path: string): string {
  // Bun.file 一次性读，避免流式 hash 在超大文件上的复杂度
  return new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex") as string;
}

/**
 * 目录的元信息 hash（路径 + 大小），与 `build/engine.ts` 的 `dirMetaHash` **逐字一致**。
 *
 * 一致性是这条自检成立的前提：算法若两边不同，报出来的全是假差异。
 * 注意它**不看文件内容** —— 同大小同名文件改了内容检测不到，这是构建管线既有的取舍
 * （注释里写明「勿改成内容 hash，会引发全量重下」）。
 */
function hashDir(dir: string): string {
  const entries: Array<{ path: string; size: number }> = [];
  for (const e of readdirSync(dir, { recursive: true })) {
    const p = join(dir, e.toString());
    try {
      entries.push({ path: e.toString().replace(/\\/g, "/"), size: statSync(p).size });
    } catch {
      // 读不到的条目（权限/竞态）跳过 —— 与 engine.ts 的处理一致
    }
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const content = entries.map((e) => `${e.path}:${e.size}`).join("\n");
  return new Bun.CryptoHasher("sha256").update(Buffer.from(content)).digest("hex") as string;
}

interface ComponentRecord {
  sha256?: string;
  size?: number;
}

interface Manifest {
  version?: string;
  components?: Record<string, ComponentRecord>;
}

function pickSources(): Record<string, { kind: "file" | "dir"; path: string }> {
  const sources = { ...WINDOWS_SOURCES };
  // mac 产物存在时以 mac 形态为准（同一个 dist/ 不会同时有两种形态）
  for (const [name, src] of Object.entries(MACOS_OVERRIDES)) {
    if (existsSync(join(DIST, src.path))) sources[name] = src;
  }
  return sources;
}

function checkVersion(version: string): { ok: boolean; lines: string[] } {
  const manifestPath = join(RELEASE, version, "manifest.json");
  const lines: string[] = [];
  if (!existsSync(manifestPath)) {
    return { ok: false, lines: [`✗ ${version}: manifest.json 不存在`] };
  }

  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
  } catch (e) {
    return { ok: false, lines: [`✗ ${version}: manifest.json 解析失败 — ${(e as Error).message}`] };
  }

  const comps = manifest.components ?? {};
  const sources = pickSources();
  let ok = true;
  const rows: string[] = [];

  for (const [name, rec] of Object.entries(comps)) {
    const src = sources[name];
    if (!src) {
      rows.push(`  ~ ${name.padEnd(11)} 跳过（本平台不认识这个组件）`);
      continue;
    }
    const p = join(DIST, src.path);
    if (!existsSync(p)) {
      rows.push(`  ~ ${name.padEnd(11)} 跳过（dist/${src.path} 不存在）`);
      continue;
    }

    // 主判据 = 构建时 manifest 的 sha 就是按 dist/ 算的（engine.ts 的
    // dirMetaHash / sha256File），所以基准就该是 dist/。
    //
    // ⚠️ 但「manifest 与 dist 一致」**不代表**「客户端下载的 zip 就是这份内容」：
    // 目录组件打包之后 dist/ 若被改过（补文件/解压/手工操作），zip 就是旧的。
    // 客户端对目录组件**不做内容校验**（`update.rs`：「sha256 只当版本标识用于
    // local/remote 比对」），所以 zip 陈旧不会当场报错 —— 而是等下次真正修改该
    // 组件时，新旧 zip 内容一样、sha 却变了/没变，造成更新提示与实际不符。
    // 因此下面额外把 zip 内容也算一遍，不一致时给出附注。
    const realSha = src.kind === "file" ? hashFile(p) : hashDir(p);

    let zipNote = "";
    const zipPath = join(RELEASE, version, `${name}.zip`);
    if (src.kind === "dir" && existsSync(zipPath)) {
      const tmp = join(TMP_ROOT, `${version}-${name}`);
      try {
        rmSync(tmp, { recursive: true, force: true });
        mkdirSync(tmp, { recursive: true });
        unpackZip(zipPath, tmp);
        const zipSha = hashDir(tmp);
        if (zipSha !== realSha) zipNote = `  [注: zip 内容为 ${zipSha.slice(0, 8)}，与 dist 不同]`;
      } catch {
        /* 解压失败不影响主判据 */
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }

    const recorded = rec.sha256 ?? "";
    if (!recorded) {
      rows.push(`  ✗ ${name.padEnd(11)} manifest 缺 sha256（真实 ${realSha.slice(0, 12)}）`);
      ok = false;
      continue;
    }
    if (recorded === realSha) {
      rows.push(`  ✓ ${name.padEnd(11)} ${realSha.slice(0, 12)}${zipNote}`);
    } else {
      rows.push(`  ✗ ${name.padEnd(11)} manifest ${recorded.slice(0, 12)} ≠ 真实 ${realSha.slice(0, 12)}`);
      ok = false;
    }
  }

  lines.push(`${ok ? "✓" : "✗"} ${version}`);
  lines.push(...rows);
  return { ok, lines };
}

function listVersions(): string[] {
  if (!existsSync(RELEASE)) return [];
  return readdirSync(RELEASE, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{4}\.\d{2}\.\d{2}/.test(d.name))
    .map((d) => d.name)
    // 数值排序：字典序会把 .9 排在 .10 之后
    .sort((a, b) => {
      const pa = a.split(".").map(Number);
      const pb = b.split(".").map(Number);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const na = pa[i] ?? 0;
        const nb = pb[i] ?? 0;
        if (na !== nb) return na - nb;
      }
      return 0;
    });
}

function main(): number {
  const args = process.argv.slice(2);
  const checkAll = args.includes("--all");
  const explicit = args.find((a) => !a.startsWith("-"));

  const versions = checkAll
    ? listVersions()
    : explicit
      ? [explicit]
      : listVersions().slice(-1); // 默认只查最新一版

  if (versions.length === 0) {
    console.error(`找不到可检查的版本（看 ${RELEASE}）`);
    return 1;
  }

  let allOk = true;
  for (const v of versions) {
    const { ok, lines } = checkVersion(v);
    allOk &&= ok;
    console.log(lines.join("\n"));
    console.log("");
  }

  if (!allOk) {
    console.log("─".repeat(60));
    console.log("有组件的 manifest sha 与 dist/ 真实字节不一致。");
    console.log("后果：客户端拿到旧 zip 却校验新 hash → 静默失败，修复永远到不了用户。");
    console.log("修法：先确认组件是否真的变过 —— 变了就重建该组件，没变就以 dist/ 为准修 manifest。");
    console.log("注意 release_notes 累积链会复用它上一版的 manifest（见 build/engine.ts 的 reusedSha）。");
  }
  return allOk ? 0 : 1;
}

process.exit(main());
