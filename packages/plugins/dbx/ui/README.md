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

⚠️ 改了 `src/` 之后必须重跑 `bun run build` 并一起提交 `dist/`。打包脚本的
REQUIRED 只能保证 `dist/index.html` 存在，保证不了它是最新的。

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
