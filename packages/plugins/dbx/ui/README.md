# dbx 面板前端

Vite + React 18 + TypeScript。面板由宿主的 `plugins.localhost/<plugin>/` 提供，
所以 `vite.config.ts` 里 **`base: "./"`** 是硬要求 —— 绝对路径会解析到别处。

## 开发

```bash
bun install
bun run build      # → ../dist/
```

产物是**入库**的（与 GUI 仓里 gui-manual 的手册产物同一做法）：插件安装后直接可用，
用户机器上不需要 Node 或构建工具。

⚠️ 改了 `src/` 之后必须重跑 `bun run build` 并一起提交 `dist/`。

**这件事现在有自动检查**：构建收尾会写 `dist/build-info.json`（记录 `ui/` 所有
源文件的指纹），打包脚本 `scripts/pack-plugins.py` 用同一套算法重算并比对 ——
改了源码没重建会直接 **FAIL**，并打印重建命令。确需用旧产物时加 `--allow-stale`。

> 指纹算法在 `vite.config.ts` 的 `computeSourceHash` 与 `pack-plugins.py` 的
> `_source_hash` 各有一份，**必须逐字节一致**：相对路径（`/` 分隔）+
> `\0` + 文件内容 sha256 + `\n`，按路径的 UTF-8 字节序排序后整体再 sha256。
> 改一边就要同步另一边 —— 不一致会让检查永远报「已过期」。

## 结构

```
src/
  api/         HTTP 客户端（统一收敛后端的三种成功形状）
  state/       zustand store
  components/  界面
  theme.ts     主题跟随（URL ?theme= + 宿主 postMessage）
  styles.css   与改造前同一套 CSS 变量
```

## 与宿主的两条约定

1. **端口**：宿主在 iframe URL 上注入 `?port=<插件进程端口>`。拿不到就没有后端可用。
2. **主题**：首帧读 `?theme=`；之后靠 `postMessage({source:"plugin:host", kind:"theme", payload:{theme}})` 更新。
