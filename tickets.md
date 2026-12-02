# Tickets: dbx 面板 UI/UX 重构

把 `.scratch/dbx-ui-refactor/PRD.md` 落到 `packages/plugins/dbx/ui`。功能与安全行为不变，只改表现层与连接表单层。

Work the **frontier**: any ticket whose blockers are all done. 本组是线性链，从上往下做。

## 1. Token 体系全量迁移

**What to build:** 面板在亮色主题下不再出现"看不见的文字"。建立语义 token 双套定义，组件层零硬编码颜色。

**Blocked by:** None — can start immediately

- [ ] `styles.css` 用新语义 token 重写 `:root`（暗）与 `.theme-light`（亮），旧变量名不保留别名
- [ ] 把 `styles.css` 里 29 处 hex + 3 处 rgb 全部改为 token 引用
- [ ] `App.tsx` 的 `#fff`（审批角标文字）改 token
- [ ] `er/ErCanvas.tsx` 的 `#fff`（激活筛选按钮文字）改 token
- [ ] `CopyExportMenus.tsx`、`DangerSqlConfirm.tsx`、`ImportDialog.tsx` 的 rgba 值改 token
- [ ] `EnginePolicySection.tsx`、`plan/PlanTree.tsx` 的 fallback 色值去掉，改用真实 token
- [ ] 修掉三个不存在的 token 引用：`--bg-base`、`--bg-selected`、`--warn`
- [ ] 全仓 grep 确认 `styles.css` 之外零 hex / rgb 字面量（图表与语法高亮除外，见 ticket 2）

## 2. 语法高亮与图表色板分主题

**What to build:** 亮色主题下 SQL 关键字、字符串、数字、注释彼此可辨；图表系列色在两种主题下都能和背景区分开。

**Blocked by:** 1

- [ ] `SqlEditor.tsx` 的高亮样式拆成明暗两份，通过已有 `Compartment` 随 `dark` 切换
- [ ] 编辑器选区色（`#2c4a6b` / `#cfe3ff`）改 token
- [ ] `ChartSvg.tsx` 的系列色与饼图色改为接收主题，明暗各一套
- [ ] 明暗两套系列色均满足图形元素 3:1 对比度

## 3. 全站焦点环

**What to build:** 键盘用户随时看得出焦点在哪。

**Blocked by:** 1

- [ ] `styles.css` 增加统一 `:focus-visible` 规则
- [ ] 对象树行、标签页补 `tabindex` 与键盘处理（方向键移动、回车激活）
- [ ] 复选框、下拉、输入框的焦点态不与 hover 态混淆
- [ ] 焦点环不遮挡相邻控件文字

## 4. 主题双形态

**What to build:** 独立运行时保留主题切换；作为插件内嵌时跟随宿主并隐藏按钮。

**Blocked by:** 1

- [ ] `theme.ts` 增加"宿主是否接管主题"的判定（URL 带 `?theme=` 即视为内嵌）
- [ ] 内嵌时隐藏切换控件；独立时保留并持久化选择
- [ ] 确认 postMessage 中途切换仍然生效（现有逻辑不动）

## 5. 窄窗口布局

**What to build:** 面板被拖到 460px 宽、520px 高时仍可完成"执行查询 → 看结果"。

**Blocked by:** 1, 3

- [ ] 增加四档宽度断点与两档高度断点
- [ ] 窄档下侧栏改为覆盖式抽屉 + 遮罩，选中对象后自动收起
- [ ] 工具栏次要按钮在窄档降级为图标，保留 `title` 与 `aria-label`
- [ ] 模式徽章在窄档只留色点，完整文案进 `title`
- [ ] 窄档下无横向溢出、按钮内文字不折行

## 6. 编辑区/结果区分隔条

**What to build:** 用户能自己决定编辑器和结果区各占多少高度，小高度浮窗里尤其重要。

**Blocked by:** 5

- [ ] 两区之间插入分隔条，支持拖拽
- [ ] 双击复位到默认比例
- [ ] 键盘上下键调整，具备 `role="separator"` 与 `aria-orientation`
- [ ] 高度持久化，窗口过矮时不恢复

## 7. 新建连接改 schema 驱动

**What to build:** 用户从网格选引擎，端口等字段自动带出预设值，不用查文档；文件型引擎自动切换字段形态。

**Blocked by:** 1

- [ ] 新增 `ui/src/lib/connection-form.cjs`：引擎元数据表、字段可见性计算、切换覆盖规则、表单校验、请求体构造
- [ ] 新增 `connection-form.test.mjs`，覆盖上述四类纯逻辑
- [ ] `AddConnectionDialog.tsx` 改为渲染引擎网格 + 条件字段
- [ ] 逐字段错误提示 + 顶部汇总 + 焦点跳到首个错误字段
- [ ] 不允许点遮罩关闭；关闭后焦点归还触发按钮
- [ ] 保留既有约束：不用 `<form onSubmit>`、回车走 `keydown`

## 8. 完整验证

**What to build:** 重构后仓库能构建、全部测试通过、产物指纹一致。

**Blocked by:** 1, 2, 3, 4, 5, 6, 7

- [ ] `cd packages/plugins/dbx/ui && node --test src/lib/*.test.mjs` 全绿
- [ ] `cd packages/plugins/dbx && DBX_DATA_DIR=<临时目录> node --test --test-concurrency=1 *.test.cjs lib/*.test.cjs` 全绿
- [ ] `vite build` 成功，`tsc --noEmit` 无类型错误
- [ ] `dist/build-info.json` 的 sourceHash 与源码一致
- [ ] 新增的 `connection-form.cjs` 计入构建指纹
