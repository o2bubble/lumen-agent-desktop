import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 插件面板由 `plugins.localhost/<pluginName>/<src>` 提供（mac/linux 是
// `plugins://localhost/...`）。**必须用相对路径**：绝对路径 `/assets/x.js`
// 会解析到那个 host 的根，而不是插件目录。
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    // 单文件进一个 chunk：面板只有一屏，拆包反而多几次跨协议请求
    chunkSizeWarningLimit: 3000,
  },
});
