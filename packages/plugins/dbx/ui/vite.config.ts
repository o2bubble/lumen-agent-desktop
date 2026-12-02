import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 面板从 `ui/` 之外**引入的共享模块**（真相源在插件根的 `lib/`）。
 *
 * 它们变了 dist 就过期，必须一起算进源指纹 —— 否则改了 `lib/sql-danger.cjs`
 * 而面板的那份没重建，打包脚本看不出来（这里正好是安全判定，不能漏）。
 * 路径相对 `ui/` 根；`pack-plugins.py` 的 SOURCE_STAMP 用同一份清单。
 */
const SHARED_SOURCES = ["../lib/sql-danger.cjs"];

/**
 * 源文件指纹 —— `ui/` 下除 `node_modules` 之外的一切。
 *
 * 打包脚本（CLI 仓 `scripts/pack-plugins.py` 的 SOURCE_STAMP）用**同一套算法**
 * 重算，与 `dist/build-info.json` 里的值比对，从而发现「改了源码忘了重建」。
 *
 * 算法（两边必须逐字节一致）：
 *   1. 相对路径统一用 `/`，按 **UTF-8 字节序** 排序
 *   2. 每个文件：`relpath` + `\0` + `sha256(内容).hex()` + `\n`
 *   3. 全部拼接后再 sha256
 *
 * 用「排除 node_modules」的黑名单而不是白名单：新增源文件自动纳入。
 * 白名单会让「新加了个文件但忘了加进列表」变成另一种静默失效。
 */
function computeSourceHash(root: string): { hash: string; fileCount: number } {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) files.push(abs);
    }
  };
  walk(root);
  for (const rel of SHARED_SOURCES) {
    const abs = join(root, rel);
    if (existsSync(abs)) files.push(abs);
  }

  const relOf = (abs: string): string => relative(root, abs).split(sep).join("/");
  files.sort((a, b) =>
    Buffer.compare(Buffer.from(relOf(a), "utf8"), Buffer.from(relOf(b), "utf8")),
  );

  const h = createHash("sha256");
  for (const abs of files) {
    const contentHash = createHash("sha256").update(readFileSync(abs)).digest("hex");
    h.update(`${relOf(abs)}\0${contentHash}\n`, "utf8");
  }
  return { hash: h.digest("hex"), fileCount: files.length };
}

/** 构建收尾时把指纹写进产物目录 —— 打包脚本据此判断产物是否过期。 */
function stampDist(): Plugin {
  let root = "";
  return {
    name: "dbx:stamp-dist",
    apply: "build",
    configResolved(config) {
      root = config.root;
    },
    closeBundle() {
      const { hash, fileCount } = computeSourceHash(root);
      const out = join(root, "..", "dist", "build-info.json");
      const info = {
        $comment:
          "构建产物指纹。打包脚本会重算 ui/ 的源哈希并与 sourceHash 比对；" +
          "不一致即说明源码改了但没重新构建。",
        sourceHash: hash,
        fileCount,
        builtAt: new Date().toISOString(),
      };
      writeFileSync(out, `${JSON.stringify(info, null, 2)}\n`, "utf8");
      this.info(
        `build-info.json → sourceHash=${hash.slice(0, 12)}… (${fileCount} files)`,
      );
    },
  };
}

// 插件面板由 `plugins.localhost/<pluginName>/<src>` 提供（mac/linux 是
// `plugins://localhost/...`）。**必须用相对路径**：绝对路径 `/assets/x.js`
// 会解析到那个 host 的根，而不是插件目录。
export default defineConfig({
  base: "./",
  resolve: {
    // 面板与服务端共用同一份纯逻辑（危险 SQL 判定）—— 别在 ui/ 里再抄一份
    alias: { "@shared": fileURLToPath(new URL("../lib", import.meta.url)) },
  },
  plugins: [react(), stampDist()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    // 单文件进一个 chunk：面板只有一屏，拆包反而多几次跨协议请求
    chunkSizeWarningLimit: 3000,
  },
});
