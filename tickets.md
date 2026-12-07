# Tickets: Tab 自带布局（spec: .scratch/tab-scoped-layout/PRD.md）

让标签自带一棵布局子树：标签内容区可以 split、拖标签、调比例，切走整块隐藏、
切回原样恢复。只做布局系统的**第 1 段**（第 2 段浮窗、第 3 段浮窗 UX 不在本组）。

Work the **frontier**: any ticket whose blockers are all done.

## 1. 模型 + 树遍历递归

**Status:** done

**What to build:** `TabInstance` 新增可选 `layout?: LayoutNode`（缺失 = 单面板，即现状）。
所有树遍历函数递归进 `tab.layout`，使按 id 寻址的既有操作（切分、移动、关闭、
可见性、比例、按面板查找、插件面板移除、标题刷新、临时面板过滤）在内部布局里
同样生效。守住「复合标签（children）与 layout 互斥」。

**Blocked by:** None — can start immediately

- [x] `TabInstance` 加 `layout?: LayoutNode`；序列化/反序列化带上它（版本号留给 Ticket 2）
- [x] 遍历递归：查找组、查找首个组、按面板查找、查找父 split、两种树映射、移除并合并、可折叠包装列、临时面板过滤、标题刷新、插件停用移除
- [x] 复合标签与 layout 互斥（创建路径与反序列化都拒绝同时存在）
- [x] 不变量测试（TDD 先红）：内部组能被找到、内部面板能被按 panelId 找到、内部切分/关闭/移动生效、临时面板在内部被过滤、互斥校验

## 2. 持久化 v2 + 迁移

**Status:** done

**What to build:** 布局 schema 版本 1 → 2；v1→v2 是恒等迁移（存量数据没有 layout）。
带内部布局的布局数据序列化 → 反序列化 → 深比较等价；内部 sizes 走既有校验归一化。

**Blocked by:** 1

- [x] `LAYOUT_SCHEMA_VERSION` 2 + `LAYOUT_MIGRATIONS` 加 v1→v2 恒等迁移
- [x] 往返测试：含内部布局的树 serialize→deserialize 深比较等价
- [x] 迁移测试：v1 数据（无 version 字段与 version:1 两种）迁移后结构与内容不变
- [x] 损坏数据兜底：内部 layout 非法（非对象/缺 tree）时不崩、回退单面板

## 3. 渲染：内部布局递归 + 保持挂载

**Status:** done

**What to build:** 带布局的标签在内容区递归渲染自己的子树（复用现有 SplitView /
TabGroupView），切走时保持挂载（`display:none`），切回状态不丢。渲染器要能把
任意子树作为根渲染，拖拽目标注册要能标注所属作用域（供 Ticket 5 用）。

**Blocked by:** 1

- [x] 标签内容区：有 `layout` 时渲染子树，否则走 `resolveTabRender`（现状）
- [x] 保持挂载：非活动带布局标签用 `display:none` 隐藏而非卸载（参考最小化浮窗的做法）
- [x] 单面板标签维持现状（只有活动标签渲染）
- [x] 内部布局的组/标签正常参与拖拽注册（默认同作用域，跨层裁决在 Ticket 5）
- [x] dev 真机验证：切走/切回时滚动位置与编辑器状态保持

## 4. 创建 / 解散 / 最后一组保护 + 右键菜单

**Status:** done

**What to build:** 标签右键 →「在标签内新建布局」子菜单（列出可加入且未在该标签里的
面板）→ 水平 split 两半：左原面板、右选中面板。右键 →「合并为单面板」保留活动内部面板。
关闭内部布局中最后一个组的最后一个标签被拒绝。

**Blocked by:** 1, 3

- [x] 创建：子菜单选面板 → `layout = split(h)[group(原面板), group(新面板)] sizes [50,50]`
- [x] 复合标签上「新建内部布局」禁用（已能显示多个面板）
- [x] 内部布局里的标签不再出现「新建内部布局」（UI 只做一层嵌套）
- [x] 解散：「合并为单面板」，panelId/title/icon 取活动内部面板
- [x] 最后一组保护：菜单禁用；直接调用无操作 + 状态提示
- [x] 不变量测试：创建/解散后的结构、互斥、拒绝行为

## 5. 拖拽作用域 + 跨层模式

**Status:** done

**What to build:** 拖拽状态记录所属作用域；默认只接受同作用域落点（窗口四边属于外层，
内部拖动时默认拒绝）。跨层模式是全局开关（跨窗口同步，沿用现有布局模式的做法），
入口在标签右键菜单，开启期间有持续可见提示。作用域裁决抽成**纯函数**并单测。

**Blocked by:** 1, 3

- [x] 纯函数 `shouldAcceptTarget(mode, sourceScope, targetScope)`（新小模块，不依赖 DOM）
- [x] 拖拽状态带作用域；候选目标筛选时调用纯函数；注册机制不动
- [x] 跨层模式：模块级开关 + 跨窗口同步 + 右键菜单入口 + 可见提示
- [x] 单测（参照现有链接裁决纯函数的写法）：同作用域接受、跨作用域默认拒绝、跨层模式接受、窗口四边在内部拖动默认拒绝
- [x] dev 真机：外层拖拽行为与改动前完全一致（收尾时由主代理补做：真实鼠标拖拽 plan 从 sidebar-left → editor-area 成功；内部拖到外层被拒）（未完成：Vite dev 可起，未做拖拽实测）

## 6. 激活路径 + 标题镜像 + i18n 收尾

**Status:** ready-for-agent

**What to build:** 「面板在哪」的树内命中带上所属外层标签；激活路径先切外层再定位内层。
带布局标签的 panelId/title/icon 镜像当前活动内部面板（标签条可读 + 降级可用）。
补齐 zh/en 文案、标签角标区分。

**Blocked by:** 1, 4

- [ ] `findPanelLocation` 树内命中带外层标签信息；激活时先展开外层组切标签，再定位内层
- [ ] 工具栏面板下拉 / 聊天引用跳转走同一激活路径（不各自特判）
- [ ] 标题镜像：序列化前与标题刷新后，带布局标签的 panelId/title/icon 同步为活动内部面板
- [ ] 带布局标签的角标（视觉区分）
- [ ] zh/en 文案补齐（创建/解散/跨层模式/提示）
