# Tickets: dbx 面板 UI/UX 重构

把 `.scratch/dbx-ui-refactor/PRD.md` 落到 `packages/plugins/dbx/ui`。功能与安全行为不变，只改表现层与连接表单层。

**2026-12-02 审阅修订**：原 PRD 写了几个**随包引擎做不到**的东西，落地时已按实测裁掉
（见文末「裁减与偏离」）。下面勾选的是**代码里真实存在且验证过**的行为。

## 1. Token 体系全量迁移 ✅

- [x] `styles.css` 用新语义 token 重写 `:root`（暗）与 `.theme-light`（亮），旧变量名不保留别名
- [x] `styles.css` 内硬编码色值全部改为 token 引用
- [x] 组件层 `#fff` / rgba 字面量改 token（图表系列色与语法高亮除外，见 ticket 2）
- [x] 修掉不存在的 token 引用（`--bg-base`、`--bg-selected`）
- [x] 全仓交叉校验：组件里 `var(--x)` 的每个 `x` 都在 `styles.css` 有定义（0 缺失）

## 2. 语法高亮与图表色板分主题 ✅

- [x] `SqlEditor.tsx` 的高亮样式拆成明暗两份，通过独立 `Compartment` 随 `dark` 切换
- [x] 编辑器选区色走 `--editor-selection`（明暗各一份）
- [x] `ChartSvg.tsx` 的系列色与饼图色改为接收 `dark`，明暗各一套
- [x] 两套系列色按各自背景取色（深色底亮色系 / 亮色底深色系）

## 3. 全站焦点环 ✅（对象树键盘导航除外）

- [x] `styles.css` 增加统一 `:focus-visible` 规则（输入类控件用 0 偏移，避免被裁）
- [x] 复选框、下拉、输入框的焦点态与 hover 态分离
- [ ] **对象树行、标签页的方向键移动 / 回车激活 —— 本版不做**。
  树行当前承担单击打开、双击重命名、箭头展开三类交互，加方向键导航需要重排事件
  模型并回归全部既有交互，超出「只改表现层」的范围。`Tab` 仍可逐控件移动。

## 4. 主题双形态 ✅

- [x] `theme.ts` 增加 `hostControlsTheme()`（URL 带 `?theme=light|dark` 即视为内嵌）
- [x] 内嵌时隐藏切换控件；独立时保留并持久化到 `localStorage`
- [x] postMessage 中途切换生效 —— **模块级单次初始化 + 单一监听**，
  修复了「后挂载的组件（图表标签等）会把主题重置回 URL 初始值」的 bug

## 5. 窄窗口布局 ✅（按钮降级为图标除外）

- [x] 四档宽度断点（1100 / 820 / 620 / 460）与两档高度断点（620 / 460）
- [x] 窄档下侧栏改为覆盖式抽屉 + 遮罩；**选中对象后自动收起**（点表名即收）
- [x] 模式徽章在 620 以下只留色点，完整文案进 `title`
- [x] 460 以下工具栏改为横向滚动、保持文字 —— 按钮里没有图标，
      强行压成 30px 只会得到一排空白方块（原样式已撤销）
- [ ] **工具栏次要按钮「降级为图标」—— 不做**：图标集不存在，
      凭空画一套超出本次范围；保留文字 + 横向滚动即可完成任务

## 6. 编辑区/结果区分隔条 ✅

- [x] 两区之间插入分隔条，支持拖拽（左右排列，调的是**宽度**不是高度）
- [x] 双击复位到默认比例
- [x] 左右方向键调整，`role="separator"` + `aria-orientation` + `aria-valuenow`
- [x] 比例持久化到 `localStorage`（`dbx-split-pct`），越界值不恢复

## 7. 新建连接改 schema 驱动 ✅

- [x] `ui/src/lib/connection-form.cjs`：引擎元数据、字段可见性、切换覆盖、校验、请求体
- [x] `connection-form.test.mjs`：覆盖上述四类纯逻辑（含「清单只含实测可用的引擎」）
- [x] `AddConnectionDialog.tsx` 改为引擎网格 + 条件字段
- [x] 逐字段错误 + 顶部汇总 + **焦点跳到首个错误字段** + 输入即清除该字段错误
- [x] 不允许点遮罩关闭；关闭后焦点归还触发按钮
- [x] 不用 `<form onSubmit>`；回车走 `keydown`，且焦点在按钮/下拉上时回车不误提交

## 8. 完整验证 ✅

- [x] `node --test src/lib/*.test.mjs`（UI 纯逻辑）全绿
- [x] `DBX_DATA_DIR=<临时目录> node --test *.test.cjs lib/*.test.cjs` 全绿
- [x] `vite build` 成功、`tsc --noEmit` 无类型错误
- [x] `dist/build-info.json` 的 sourceHash 与源码一致（`pack-plugins.py --check` 通过）

---

## 裁减与偏离（2026-12-02 审阅）

对随包 `dbx-mcp.exe` 逐项实测后，以下**按 PRD 会做错**的东西已改掉：

| 原计划 | 实测/事实 | 现在的做法 |
|---|---|---|
| 引擎网格含 MariaDB | `INVALID_CONNECTION_TYPE: Unsupported database type: mariadb` | 从清单移除；MariaDB 按 `mysql` 类型连 |
| 引擎网格含 Oracle | `oracle driver is not installed. Please install it from the Driver Manager.` | 移除（插件不带 Driver Manager） |
| 引擎网格含 DuckDB | `DuckDB driver is not installed. ... DBX_DUCKDB_DRIVER_PATH` | 移除；文件型只剩 SQLite |
| 表单有 TLS 控件（禁用态） | 引擎的 `ssl` 参数**没有**从 `server.cjs` 透传，表单从未渲染它 | 删除死字段与「把 TLS 改关闭」的提示文案 |
| 文案「10 个常用引擎」 | 实际可用 7 个 | 改为「随包可用的引擎」 |
| 市场文案「内置 100+ 数据库」 | 注册表接受很多类型，但**驱动随包安装的只是子集**（Oracle/DuckDB/Snowflake 均报 not installed） | 改为列出实测可用的引擎 |

另修：切换「文件型 ↔ 网络型」时连接名被清空的 bug（`applyEngineChange` 未保留无关字段）。
