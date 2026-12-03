// ── 布局锚点常量 ──
//
// 系统锚点（必须始终存在的组）与默认布局的结构性 group id。
//
// 这些名字此前散落在 5 张表 + 多处字符串字面量里（共约 60 处），改布局结构
// 要同步改 5 个地方，漏一个就是运行时找不到组。集中到这里之后：
//   · 配置表引用常量，不再写字面量
//   · 组件里的「切换左栏/右栏」等语义入口也引用常量
//
// 注意：这些 id 会**持久化到用户的布局数据**里，改名等于破坏所有存量布局。
// 常量化的目的是「只定义一处」，不是「方便改」。

/** 布局树里的结构性 group id（顺序与默认树一致，供需要遍历的场景用） */
export const LAYOUT_GROUP_IDS = {
  /** 左侧图标栏（会话/文件/计划/子代理/技能/快捷提示/工作进程/插件市场） */
  sidebarLeft: "sidebar-left",
  /** 中央编辑器区（超级桌面/编辑器/笔记） */
  editorArea: "editor-area",
  /** 底部可拖出的空容器 */
  bottomPanel: "bottom-panel",
  /** 聊天消息区 */
  chatMessages: "chat-messages-group",
  /** 聊天输入区（含终端 tab） */
  chatInput: "chat-input-group",
  /** 右侧聊天整列（消息 + 输入） */
  chatSplit: "chat-split",
  /** 中央整列（编辑器 + 底部） */
  centerColumn: "center-column",
} as const;

/**
 * 系统锚点 group —— **只能隐藏，不能删除**。
 *
 * 删掉这些组会让布局失去骨架（例如没有聊天区就再也打不开会话），
 * 所以 closeGroup 会拒绝，UI 侧也只提供「隐藏」。
 */
export const PINNED_GROUPS: ReadonlySet<string> = new Set<string>([
  LAYOUT_GROUP_IDS.sidebarLeft,
  LAYOUT_GROUP_IDS.editorArea,
  LAYOUT_GROUP_IDS.chatMessages,
  LAYOUT_GROUP_IDS.chatInput,
  LAYOUT_GROUP_IDS.bottomPanel,
]);

/** 拖到窗口四边时落进哪个组 */
export const ROOT_EDGE_GROUPS: Record<"left" | "right" | "top" | "bottom", string> = {
  left: LAYOUT_GROUP_IDS.sidebarLeft,
  right: LAYOUT_GROUP_IDS.chatMessages,
  bottom: LAYOUT_GROUP_IDS.bottomPanel,
  top: LAYOUT_GROUP_IDS.editorArea,
};
