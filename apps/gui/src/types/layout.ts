/**
 * 布局树类型定义
 *
 * 整个工作区是一棵树，每个节点要么是 SplitNode（分割容器）
 * 要么是 TabGroup（标签组，包含可切换的标签页）。
 */

export type LayoutNode = SplitNode | TabGroup;

/** 浮窗可吸附的边（见 stores/dragScope.ts 的 snapToEdge） */
export type EdgeSide = "left" | "right" | "top" | "bottom";

/** 可序列化的图标键 — 布局持久化直接存这个字符串，由 utils/icons.tsx 的 iconFor() 映射到组件 */
export type IconKey =
  | "editor" | "workers" | "plan" | "subagents" | "messages" | "input"
  | "sessions" | "skills" | "files" | "settings" | "terminal" | "superDesktop"
  | "askQuestion" | "desktopItemView" | "profileManager" | "feedback" | "update"
  | "explorer" | "search" | "outline" | "compoundGroup" | "file" | "notes"
  | "quickPrompts" | "help" | "diagnostics" | "default" | "user"
  | "folderKanban" | "package" | "grid3x3" | "layoutGrid" | "combine" | "gitBranch"
  | "broom" | "announcement" | "database";

/**
 * 图标说明符 —— 内置键，或**插件自带的 SVG**：`svg:<viewBox>|<path 的 d>`
 * （例：`svg:0 0 24 24|M3 5v14a9 3 0 0 0 18 0V5`）。
 *
 * 为什么要这一档：内置键是「键名 → 宿主里编译好的组件」，加一个新名字就得
 * 重编宿主、让所有用户更新 —— 插件作者想换个图标得等 GUI 发版。
 * `svg:` 形式把图形本身放进插件清单，宿主只负责渲染，
 * **以后再加图标不需要更新 GUI**。
 *
 * 只接受纯 path 几何数据（见 utils/icons.tsx 的 parseSvgIcon 白名单），
 * 不执行任何脚本、不引外部资源，因此与内置键同等安全。
 */
export type IconSpec = IconKey | `svg:${string}`;

/** 分割容器 — 水平或垂直排列子节点，带可拖拽分隔线 */
export interface SplitNode {
  type: "split";
  id: string;
  direction: "horizontal" | "vertical";
  children: LayoutNode[];
  /** 每个子节点的尺寸比例（百分比），和 children 一一对应 */
  sizes: number[];
  /** 可见状态（split 级）— 2026-09-09: 左列/拆分列整体可隐藏（内部切分的面板随列一起）
   *  expanded=完整, collapsed=仅图标栏, hidden=整列消失 */
  visibility?: Visibility;
}

/** TabGroup 显示风格 */
export type TabStyle = "tabs" | "activity" | "activity-right" | "activity-bottom";

/** 面板可见性三态 */
export type Visibility = "expanded" | "collapsed" | "hidden";

/** 标签组 — 一组可切换的标签页，当前只能一个活跃 */
export interface TabGroup {
  type: "group";
  id: string;
  tabs: TabInstance[];
  activeTabId: string | null;
  /** 标签显示风格: "tabs" 横排顶部, "activity" 竖排左侧图标栏 */
  tabStyle?: TabStyle;
  /** 可见状态: expanded=完整, collapsed=仅图标栏(activity), hidden=隐藏 */
  visibility?: Visibility;
  /**
   * 面板数据更新时**自动展开这一组并激活对应标签**，5 秒后收回。
   *
   * 只对支持发送「面板更新」信号的面板有效（见 `Events.PANEL_UPDATED`）——
   * 比如聊天消息面板在新消息到达时会发。
   * 用户手动操作（折叠/展开）会取消这次自动收回。
   */
  autoExpandOnUpdate?: boolean;
  /**
   * 鼠标悬停在**折叠条**上时自动临时展开，移开收回。
   *
   * 让「收了但不放心」的组也能随手瞄一眼 —— 与贴边浮窗的悬停展开同一思路。
   * 只对 collapsed 状态生效；缺省 = 不展开（保持稳定的收起形态）。
   */
  hoverExpand?: boolean;
  /**
   * 只有一个标签时**也显示**标签栏。
   *
   * 默认行为是「单标签省空间、把标签栏藏起来」。用户可以在布局编辑模式里
   * 把它打开，让某个组始终露出标签栏（例如想一眼看到当前是什么面板）。
   * 缺省 = false（保持原有省空间行为）。
   */
  alwaysShowTabBar?: boolean;
}

/** 悬浮面板外壳配置 — 缺省即传统浮窗（带标题栏、不透明、可缩放）。
 *  **仅作用于主窗口内的 FloatingWindow**；TauriWindow（外部子窗口）不受影响。 */
export interface FloatingChrome {
  /** 标题栏（含标题/tab、关闭按钮、拖拽入坞、右键菜单）。默认 true */
  titleBar?: boolean
  /** 面板背景与圆角。false = 透明，由内容自绘。默认 true */
  background?: boolean
  /** 边框。默认 true */
  border?: boolean
  /** 投影。默认 true */
  shadow?: boolean
  /** 8 方向缩放手柄。默认 true */
  resizable?: boolean
}

/**
 * 窗口几何 —— 浮窗与原生子窗口共用。
 *
 * 两者此前各写一遍 x/y/width/height，漂移风险是实打实的：改浮窗的保存逻辑
 * 很容易漏掉 Tauri 窗口那一份。字段语义两边一致（视口坐标 + 像素尺寸）。
 */
export interface WindowGeometry {
  /** 距视口左上的像素偏移 */
  x: number;
  y: number;
  /** 像素尺寸 */
  width: number;
  height: number;
}

/**
 * 窗口内的标签组 —— 浮窗与原生子窗口共用。
 *
 * 与树里的 `TabGroup` 的差别，正是这两个字段：
 *   · **没有 `visibility`** —— 三态可见性（expanded/collapsed/hidden）是布局树
 *     的概念。窗口的显隐由 `FloatingWindow.minimized` 或原生窗口本身表达。
 *     早先窗口复用 TabGroup 时，代码会写 `fp.group.visibility = "expanded"`，
 *     但**没有任何渲染层读它** —— 写了个寂寞，还让"面板是否打开"的判断依赖
 *     一个永远不成立的条件。
 *   · **没有 `tabStyle`** —— 窗口内固定是横排标签，渲染在 FloatingRenderer 里，
 *     从不读这个字段。
 *
 * 保留 `type: "group"` 是有意的：`findTabByPanelId` 等遍历函数直接复用，
 * 不必为窗口再写一套。
 */
export interface WindowTabGroup {
  type: "group";
  id: string;
  tabs: TabInstance[];
  activeTabId: string | null;
}

/** 悬浮面板 — 脱离布局树的 position:fixed 窗口，内嵌一个标签组 */
export interface FloatingWindow extends WindowGeometry {
  type: "floating";
  id: string;
  group: WindowTabGroup;
  /** 层叠次序：值越大越靠前 */
  zIndex: number;
  /**
   * 贴边吸附：有值 = 已吸附到该边并收缩成一条窄条（悬停展开）。
   * 拖到边缘附近松手时自动吸附；右键菜单可取消。
   */
  edge?: EdgeSide;
  /** 外壳配置。缺省 = 传统浮窗（等价于全部 true）。
   *  拖动入口：有标题栏走标题栏；无标题栏时，内容中标记 `data-float-drag`
   *  的元素（可多个）即为拖拽区，宿主委托处理 —— 没标就拖不动。 */
  chrome?: FloatingChrome;
  /**
   * 已固定（pin / lock）：位置与尺寸**不允许修改** —— 拖动、缩放、贴边吸附全部禁用。
   * 用来把一块内容钉在角落当常驻工具（例如终端），避免误拖。
   * 取消固定的入口：标题栏的图钉按钮，或无标题栏时的右键菜单。
   */
  pinned?: boolean;
  /**
   * 已最小化：窗口从画面上消失，但**组件保持挂载**（只是 `display:none`），
   * 所以 React state / iframe / 滚动位置 / 正在流式写入的内容都还在，
   * 还原时不会重新渲染一遍。
   *
   * 最小化后的入口在底部 Dock 条（见 MinimizedDock）。
   */
  minimized?: boolean;
}

/** Tauri 原生子窗口 — 独立的 WebView2 窗口，内嵌一个 TabGroup */
export interface TauriWindow extends WindowGeometry {
  type: "tauri";
  id: string;
  /** Tauri webview label，匹配 `create_floating_window` 的 label 参数 */
  label: string;
  group: WindowTabGroup;
}

/**
 * 标签内部的浮窗。
 *
 * 形状与 `FloatingWindow` 相同，但 **`x` / `y` 相对所属标签的内容区**（不是视口），
 * 且渲染在内容区的定位上下文里、被它裁切。单独取名是为了让两种语义在类型上可辨 ——
 * 把视口坐标的浮窗误当成内容区坐标会直接飘出屏幕。
 */
export interface TabFloatingWindow extends WindowGeometry {
  type: "floating";
  id: string;
  group: WindowTabGroup;
  /** 层叠次序：只在所属标签内部比较 */
  zIndex: number;
  /** 贴边吸附（同 FloatingWindow.edge，相对所属标签的内容区） */
  edge?: EdgeSide;
  /** 已固定：位置与尺寸不允许修改（同 FloatingWindow.pinned，相对所属标签的内容区） */
  pinned?: boolean;
  chrome?: FloatingChrome;
  /** 最小化：只藏不卸（与全局浮窗同一套语义） */
  minimized?: boolean;
}

/** 标签实例 — 可以是单 panel 也可以是复合组（嵌套子 tab） */
export interface TabInstance {
  id: string;
  /** 单 panel: 引用注册 panel；复合组: 为空串，由 children 驱动 */
  panelId: string;
  viewId?: string;
  title: string;
  icon?: IconSpec;
  /** 复合组：嵌套子 tab，Activity Bar 只占一个图标位 */
  children?: TabInstance[];
  activeChildId?: string | null;
  /**
   * 标签标题（与图标）跟随哪个面板。
   *
   * - 缺省 = **本标签自己的面板**（`panelId` 对应的那个）。这也是创建内部布局
   *   后用户预期的行为：把「计划」拖进「消息」标签的布局里，标签仍应叫「消息」。
   * - `"active"` = 跟随当前活动的内层面板（旧行为，保留为可选项）
   * - 其它字符串 = 某个内层标签的 id，固定跟随它
   */
  titleSource?: string;
  /**
   * 用户手动指定的图标（覆盖自动推导）。
   *
   * 带内部布局的标签，图标默认**镜像当前活动的内层面板**；复合标签默认取首个
   * 子面板的图标。设了这个字段就以它为准 —— 用户可能想让这个标签一眼认出来，
   * 而不是跟着内层切换而变。
   */
  iconOverride?: IconSpec;
  /**
   * 标签自带的**浮动面板**（Tab-scoped floats）。
   *
   * 与全局浮窗（`floatingPanels`）的区别：坐标相对**本标签的内容区**而不是视口，
   * 渲染为 `position: absolute` 并被内容区 `overflow: hidden` 裁切，位置也限制在
   * 内容区内；切走标签时随挂载层一起隐藏（保持挂载，状态不丢）。
   *
   * 由「把内部布局里的标签拖到空白处」创建。
   */
  floats?: TabFloatingWindow[];
  /**
   * 标签自带的布局子树（Tab-scoped layout）。**缺失 = 单面板（现状）**。
   *
   * 与 `children` 互斥：一个标签要么是复合组，要么自带布局，不能同时有
   * （反序列化时同时存在会丢弃 layout 并 warn）。
   *
   * 带布局的标签，其 `panelId` / `title` / `icon` 镜像**当前活动的内部面板**，
   * 让标签条可读、也让忽略 layout 的旧版本仍能渲染出合理内容。
   *
   * 所有遍历布局树的函数都必须递归进这里（按 id 寻址的操作因此无需 scope 参数）。
   */
  layout?: LayoutNode;
}

/**
 * 是不是复合组 tab。
 *
 * **判据集中在这里**：早先各处用 `panelId === ""` / `children?.length` 各判各的，
 * 两个字段理论上会不一致（例如 children 被清空但 panelId 忘了同步），
 * 于是标题刷新、渲染、拖拽拆分的判断会在同一条数据上给出不同答案。
 *
 * 以 `children` 为准：它是复合组真正的载荷；`panelId === ""` 只是它的副产物。
 */
export function isCompoundTab(tab: Pick<TabInstance, "panelId" | "children">): boolean {
  return (tab.children?.length ?? 0) > 0;
}

/** 复合组的当前子 tab（无子时返回 undefined）。 */
export function activeChildOf(tab: TabInstance): TabInstance | undefined {
  if (!tab.children?.length) return undefined;
  return tab.children.find((c) => c.id === tab.activeChildId) ?? tab.children[0];
}

/**
 * 前序遍历布局树，取**第一个**标签（票 59 / Batch 26）。
 *
 * group：`activeTabId` 命中的标签，否则 tabs[0]（空组 → null）；
 * split：按 children 顺序取第一个非 null 的结果。
 *
 * 为什么要它：`tab.floats[].group` 的 split 根（Batch 25 起 store 接受）没有 `.tabs`，
 * 凡是按「浮窗 group 的首个/活动标签」取标题/图标的地方（FloatingPanelView 标题栏、
 * TabFloatsLayer 最小化还原入口）都得走这棵递归，不能直接 `group.tabs.find`。
 */
export function firstTabInNode(node: LayoutNode | null | undefined): TabInstance | null {
  if (!node) return null;
  if (node.type === "split") {
    for (const c of node.children ?? []) {
      const t = firstTabInNode(c);
      if (t) return t;
    }
    return null;
  }
  const tabs = node.tabs ?? [];
  return tabs.find((t) => t.id === node.activeTabId) ?? tabs[0] ?? null;
}

/**
 * 递归统计布局树里所有 group 的标签总数（票 59 / Batch 26）。
 * `floatingTabMenu` 的「浮动标签」项 disabled 判定用 —— 对 split 根不能再 `group.tabs.length`。
 */
export function countTabsInNode(node: LayoutNode | null | undefined): number {
  if (!node) return 0;
  if (node.type === "split") {
    let n = 0;
    for (const c of node.children ?? []) n += countTabsInNode(c);
    return n;
  }
  return node.tabs?.length ?? 0;
}

/**
 * 子树是否整体不可见 —— split 直接 hidden，或孩子全部 hidden。
 *
 * **单一实现**：渲染侧（LayoutRenderer 的 getVis）与 store 侧（折叠上移判定
 * 「有没有兄弟接得住空间」）必须给出同一个答案，早先各写一份递归，
 * 改语义时必然漂移。
 */
export function isSubtreeHidden(node: LayoutNode): boolean {
  if (node.type === "group") return (node.visibility || "expanded") === "hidden";
  if ((node.visibility || "expanded") === "hidden") return true;
  return node.children.every((c) => isSubtreeHidden(c));
}
